import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateManagedDbCaFiles,
  evaluateManagedDbDeployScript,
  evaluateManagedDbEnvironment,
  evaluateManagedDbOverlay,
} from './managed-db-env-check.mjs';

const VALID = {
  DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem',
  DB_USERNAME: 'app',
  DB_PASSWORD: 'secret-value',
  DB_SSL_CA_DIR: '/etc/egov/db-ca',
};

test('관리형 DB 접속 변수: 외부 주소·verify-full·마운트한 CA 면 통과한다', () => {
  assert.deepEqual(evaluateManagedDbEnvironment(VALID), []);
  assert.deepEqual(evaluateManagedDbEnvironment({ ...VALID,
    DB_URL: 'jdbc:postgresql://[2001:db8::1]/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem&currentSchema=public' }), []);
});

test('관리형 DB 접속 변수: 번들 DB·루프백·약한 SSL·CA 밖 경로·클래스 옵션은 붉다', () => {
  const cases = {
    'jdbc:postgresql://db:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem': /번들 DB/,
    'jdbc:postgresql://localhost/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem': /루프백/,
    'jdbc:postgresql://pg.example.com/egovdb?sslmode=require&sslrootcert=/app/certs/db/ca.pem': /verify-full/,
    'jdbc:postgresql://pg.example.com/egovdb?sslmode=verify-full': /sslrootcert/,
    'jdbc:postgresql://pg.example.com/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/../../etc/passwd': /sslrootcert/,
    'jdbc:postgresql://pg.example.com/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem&sslfactory=evil.Factory': /허용 목록 밖/,
    'jdbc:postgresql://pg.example.com/egovdb?sslmode=verify-full&sslmode=disable&sslrootcert=/app/certs/db/ca.pem': /두 번/,
    'jdbc:mysql://pg.example.com/egovdb': /형식/,
    'jdbc:postgresql://pg.example.com/egovdb?%73slmode=verify-full&sslrootcert=/app/certs/db/ca.pem': /인코딩/,
  };
  for (const [url, expected] of Object.entries(cases)) {
    const problems = evaluateManagedDbEnvironment({ ...VALID, DB_URL: url });
    assert.ok(problems.some((problem) => expected.test(problem)), `${url} → ${problems.join(' / ')}`);
    assert.ok(problems.every((problem) => !problem.includes('secret-value')), '값을 출력하지 않는다');
  }
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: '' }).some((p) => p.includes('DB_SSL_CA_DIR')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: 'scripts' }).some((p) => p.includes('절대 경로')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: './ca' }).some((p) => p.includes('절대 경로')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: '/etc/egov:ro' }).some((p) => p.includes('절대 경로')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: '/etc/egov/db-ca ' }).some((p) => p.includes('공백')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_SSL_CA_DIR: ' /etc/egov/db-ca' }).some((p) => p.includes('공백')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_URL: ` ${VALID.DB_URL}` }).some((p) => p.includes('공백')));
  assert.ok(evaluateManagedDbEnvironment({ ...VALID, DB_URL: `${VALID.DB_URL} ` }).some((p) => p.includes('공백')));
  assert.ok(evaluateManagedDbEnvironment({}).length >= 4);
});

test('관리형 DB 오버레이 원문은 번들 DB 를 빼고 db 대기를 지우며 CA 를 읽기 전용으로 붙인다', () => {
  const source = readFileSync(new URL('../docker-compose.managed-db.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(evaluateManagedDbOverlay(source), []);
  assert.ok(evaluateManagedDbOverlay(source.replace('profiles: ["bundled-db"]', 'image: postgres:17')).length > 0,
    '번들 DB 를 남기면 붉다');
  assert.ok(evaluateManagedDbOverlay(source.replace('depends_on: !reset {}', 'depends_on: {}')).length > 0,
    'db 대기를 남기면 붉다');
  assert.ok(evaluateManagedDbOverlay(source.replace(':/app/certs/db:ro', ':/app/certs/db')).length > 0,
    'CA 를 쓰기 가능하게 붙이면 붉다');
  assert.ok(evaluateManagedDbOverlay(`${source}\n      TRUSTED_EDGE_PROXY: 10.0.0.1\n`).length > 0, '신뢰 경계를 다시 정하면 붉다');
});

test('호스트 CA 파일 검사: 실디렉터리·읽기 가능 파일이면 통과하고 누락·비파일·탈출 심볼릭 링크는 붉다', () => {
  const work = mkdtempSync(join(tmpdir(), 'managed-db-ca-'));
  const caDir = join(work, 'ca');
  const outsideFile = join(work, 'outside.pem');
  try {
    mkdirSync(caDir);
    const certPath = join(caDir, 'ca.pem');
    writeFileSync(certPath, 'dummy-cert');
    writeFileSync(outsideFile, 'outside-cert');
    chmodSync(caDir, 0o755);
    chmodSync(certPath, 0o644);
    chmodSync(outsideFile, 0o644);

    const env = { ...VALID, DB_SSL_CA_DIR: caDir };
    assert.deepEqual(evaluateManagedDbCaFiles(env), []);
    assert.ok(evaluateManagedDbCaFiles({ ...env, DB_SSL_CA_DIR: `${caDir} ` }).some((p) => p.includes('공백')));
    assert.ok(evaluateManagedDbCaFiles({ ...env, DB_SSL_CA_DIR: ` ${caDir}` }).some((p) => p.includes('공백')));

    assert.ok(evaluateManagedDbCaFiles({ ...VALID, DB_SSL_CA_DIR: join(work, 'missing') }).length > 0);
    assert.ok(evaluateManagedDbCaFiles({ ...VALID, DB_SSL_CA_DIR: certPath }).length > 0);
    assert.ok(evaluateManagedDbCaFiles({
      ...env,
      DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/missing.pem',
    }).length > 0);

    try {
      const linkCert = join(caDir, 'link.pem');
      symlinkSync('../outside.pem', linkCert);
      const escapeUrl = 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/link.pem';
      assert.ok(evaluateManagedDbCaFiles({ ...env, DB_URL: escapeUrl }).some((p) => p.includes('바깥')));
    } catch (err) {
      // Windows 비관리자 환경 등에서 심볼릭 링크 생성 권한(EPERM)이 없으면 realpathSync 목으로 탈출 탐지를 검증한다.
      if (err?.code !== 'EPERM') throw err;
      const fakeFs = {
        statSync: () => ({ isDirectory: () => true, isFile: () => true }),
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => (p === caDir ? '/etc/egov/ca' : '/etc/outside.pem'),
      };
      const problems = evaluateManagedDbCaFiles(env, fakeFs);
      assert.ok(problems.some((p) => p.includes('바깥')));
    }

    // 같은 디렉터리 내부를 가리키더라도 절대 심볼릭 링크(최종 파일 및 상대 링크가 거치는 중간 디렉터리)는 거부하고, 내부 상대 심볼릭 링크는 허용한다.
    try {
      const absInsideLink = join(caDir, 'abs-inside.pem');
      symlinkSync(certPath, absInsideLink);
      assert.ok(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/abs-inside.pem',
      }).some((p) => p.includes('절대 심볼릭 링크')));

      const archiveReal = join(caDir, 'archive-real');
      mkdirSync(archiveReal);
      writeFileSync(join(archiveReal, 'root.pem'), 'dummy-root-cert');
      chmodSync(archiveReal, 0o755);
      chmodSync(join(archiveReal, 'root.pem'), 0o644);
      const archiveLink = join(caDir, 'archive-abs');
      symlinkSync(archiveReal, archiveLink);
      const relViaAbsDir = join(caDir, 'via-abs-dir.pem');
      symlinkSync('archive-abs/root.pem', relViaAbsDir);
      assert.ok(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/via-abs-dir.pem',
      }).some((p) => p.includes('절대 심볼릭 링크')));

      const relInsideLink = join(caDir, 'rel-inside.pem');
      symlinkSync('archive-real/root.pem', relInsideLink);
      assert.deepEqual(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/rel-inside.pem',
      }), []);

      // 부모 디렉터리(..)를 나갔다 다시 들어오는 링크는 컨테이너 마운트(/app/certs/db) 바깥을 거치므로 거부하고,
      // CA 루트 안의 하위 디렉터리에서 .. 로 올라오는 내부 상대 링크는 허용한다(CLI 엔트리포인트까지 함께 검증).
      const bounceLink = join(caDir, 'bounce.pem');
      symlinkSync('../ca/ca.pem', bounceLink);
      assert.ok(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/bounce.pem',
      }).some((p) => p.includes('바깥')));

      const subDir = join(caDir, 'sub');
      mkdirSync(subDir);
      chmodSync(subDir, 0o755);
      const subRelLink = join(subDir, 'rel-up.pem');
      symlinkSync('../ca.pem', subRelLink);
      assert.deepEqual(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/sub/rel-up.pem',
      }), []);

      const cliPath = fileURLToPath(new URL('./managed-db-env-check.mjs', import.meta.url));
      const relUpCli = execFileSync(process.execPath, [cliPath, '--check-ca-files'], {
        env: {
          ...process.env,
          ...env,
          DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/sub/rel-up.pem',
        },
        encoding: 'utf8',
      });
      assert.match(relUpCli, /통과/);
      const bounceCli = spawnSync(process.execPath, [cliPath, '--check-ca-files'], {
        env: {
          ...process.env,
          ...env,
          DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/bounce.pem',
        },
        encoding: 'utf8',
      });
      assert.equal(bounceCli.status, 1);
    } catch (err) {
      if (err?.code !== 'EPERM') throw err;
      const absInsideFs = {
        statSync: (p) => ({ isDirectory: () => p === caDir, isFile: () => p !== caDir }),
        lstatSync: (p) => ({ isSymbolicLink: () => p === certPath }),
        readlinkSync: () => '/host/etc/egov/db-ca/real-ca.pem',
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => p,
      };
      assert.ok(evaluateManagedDbCaFiles(env, absInsideFs).some((p) => p.includes('절대 심볼릭 링크')));

      const nestedArchiveDir = join(caDir, 'archive');
      const nestedRootPem = join(nestedArchiveDir, 'root.pem');
      const viaAbsDirFs = {
        statSync: (p) => ({ isDirectory: () => p === caDir || p === nestedArchiveDir, isFile: () => p === certPath || p === nestedRootPem }),
        lstatSync: (p) => ({ isSymbolicLink: () => p === certPath || p === nestedArchiveDir }),
        readlinkSync: (p) => (p === certPath ? 'archive/root.pem' : '/host/etc/egov/db-ca/archive-real'),
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => (p === caDir ? caDir : nestedRootPem),
      };
      assert.ok(evaluateManagedDbCaFiles(env, viaAbsDirFs).some((p) => p.includes('절대 심볼릭 링크')));

      const relInsideFs = {
        statSync: (p) => ({ isDirectory: () => p === caDir || p === nestedArchiveDir, isFile: () => p === certPath || p === nestedRootPem }),
        lstatSync: (p) => ({ isSymbolicLink: () => p === certPath }),
        readlinkSync: () => 'archive/root.pem',
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => (p === certPath ? nestedRootPem : p),
      };
      assert.deepEqual(evaluateManagedDbCaFiles(env, relInsideFs), []);

      const parentBounceFs = {
        statSync: (p) => ({ isDirectory: () => p === caDir, isFile: () => p === certPath }),
        lstatSync: (p) => ({ isSymbolicLink: () => p === certPath }),
        readlinkSync: () => '../ca/ca.pem',
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => p,
      };
      assert.ok(evaluateManagedDbCaFiles(env, parentBounceFs).some((p) => p.includes('바깥')));

      const subDirPath = join(caDir, 'sub');
      const subRelPath = join(subDirPath, 'rel-up.pem');
      const subRelFs = {
        statSync: (p) => ({ isDirectory: () => p === caDir || p === subDirPath, isFile: () => p === subRelPath || p === certPath, mode: 0o40755 }),
        lstatSync: (p) => ({ isSymbolicLink: () => p === subRelPath, mode: 0o40755 }),
        readlinkSync: () => '../ca.pem',
        accessSync: () => {},
        constants: { R_OK: 4 },
        realpathSync: (p) => (p === subRelPath ? certPath : p),
      };
      assert.deepEqual(evaluateManagedDbCaFiles({
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/sub/rel-up.pem',
      }, subRelFs), []);
    }

    // 중간 하위 디렉터리(archive)에 o+x 탐색 권한이 없으면(0700) 거부한다.
    const nestedDir = join(caDir, 'archive');
    const nestedCert = join(nestedDir, 'root.pem');
    const unsearchableSubdirFs = {
      statSync: (p) => ({ isDirectory: () => p === caDir || p === nestedDir, isFile: () => p === certPath || p === nestedCert, mode: p === nestedDir ? 0o40700 : (p === caDir ? 0o40755 : 0o100644) }),
      lstatSync: (p) => ({ isSymbolicLink: () => p === certPath, mode: p === nestedDir ? 0o40700 : 0o100644 }),
      readlinkSync: () => 'archive/root.pem',
      accessSync: () => {},
      constants: { R_OK: 4 },
      realpathSync: (p) => (p === certPath ? nestedCert : p),
    };
    assert.ok(evaluateManagedDbCaFiles(env, unsearchableSubdirFs).some((p) => p.includes('탐색 권한')));

    // 비루트 컨테이너 계정(spring)이 읽지 못하는 디렉터리(0700)·파일(0600) 권한은 거부한다.
    const unsearchableDirFs = {
      statSync: (p) => ({ isDirectory: () => p === caDir, isFile: () => p !== caDir, mode: p === caDir ? 0o40700 : 0o100644 }),
      accessSync: () => {},
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.ok(evaluateManagedDbCaFiles(env, unsearchableDirFs).some((p) => p.includes('탐색 권한')));

    const unreadableCertFs = {
      statSync: (p) => ({ isDirectory: () => p === caDir, isFile: () => p !== caDir, mode: p === caDir ? 0o40755 : 0o100600 }),
      accessSync: () => {},
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.ok(evaluateManagedDbCaFiles(env, unreadableCertFs).some((p) => p.includes('읽기 권한')));

    // 컨테이너 실행 UID/GID 기준 정확 판정:
    // - spring(100:101) 소유의 0750/0640 은 호스트 실행자 accessSync 실패와 무관하게 통과한다.
    // - spring 소유 0004(uid=100, mode=0100004) 는 host other(r) 여도 컨테이너 소유자 읽기 비트가 없으므로 거부한다.
    // - spring 그룹(gid=101) 0750/0640 은 통과하고, 소유·그룹 모두 다른 0705/0604 는 non-world-readable 이면 거부한다.
    const springOwned0750Fs = {
      statSync: (p) => ({
        isDirectory: () => p === caDir,
        isFile: () => p !== caDir,
        mode: p === caDir ? 0o40750 : 0o100640,
        uid: 100,
        gid: 101,
      }),
      accessSync: () => { throw new Error('EACCES for host deployer'); },
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.deepEqual(evaluateManagedDbCaFiles(env, springOwned0750Fs, { containerUid: 100, containerGid: 101 }), []);
    assert.ok(evaluateManagedDbCaFiles(env, springOwned0750Fs, { containerUid: 200, containerGid: 200 }).length >= 2);
    assert.deepEqual(evaluateManagedDbCaFiles(env, springOwned0750Fs, { deferRuntimeUid: true }), []);

    const springOwned0004Fs = {
      statSync: (p) => ({
        isDirectory: () => p === caDir,
        isFile: () => p !== caDir,
        mode: p === caDir ? 0o40755 : 0o100004,
        uid: 100,
        gid: 101,
      }),
      accessSync: () => {},
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.ok(evaluateManagedDbCaFiles(env, springOwned0004Fs, { containerUid: 100, containerGid: 101 }).some((p) => p.includes('읽기 권한')));
    assert.ok(evaluateManagedDbCaFiles(env, springOwned0004Fs).some((p) => p.includes('읽기 권한')));

    const groupOwned0750Fs = {
      statSync: (p) => ({
        isDirectory: () => p === caDir,
        isFile: () => p !== caDir,
        mode: p === caDir ? 0o40750 : 0o100640,
        uid: 0,
        gid: 101,
      }),
      accessSync: () => { throw new Error('EACCES'); },
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.deepEqual(evaluateManagedDbCaFiles(env, groupOwned0750Fs, { containerUid: 100, containerGid: 101 }), []);

    const groupNoExec0705Fs = {
      statSync: (p) => ({
        isDirectory: () => p === caDir,
        isFile: () => p !== caDir,
        mode: p === caDir ? 0o40705 : 0o100640,
        uid: 0,
        gid: 101,
      }),
      accessSync: () => { throw new Error('EACCES'); },
      constants: { R_OK: 4 },
      realpathSync: (p) => p,
    };
    assert.ok(evaluateManagedDbCaFiles(env, groupNoExec0705Fs, { containerUid: 100, containerGid: 101 }).some((p) => p.includes('탐색 권한')));

    // CLI 엔트리포인트(--check-ca-files, 안전 하위 경로, 이탈 경로 및 미지원 인자 거부) — 공백·비ASCII 경로에서도 fileURLToPath 로 안전하게 실행한다.
    const nestedDirCli = join(caDir, 'nested');
    mkdirSync(nestedDirCli);
    chmodSync(nestedDirCli, 0o755);
    const nestedCertCli = join(nestedDirCli, 'ca.pem');
    writeFileSync(nestedCertCli, 'nested-cert');
    chmodSync(nestedCertCli, 0o644);

    const scriptPath = fileURLToPath(new URL('./managed-db-env-check.mjs', import.meta.url));
    const okOut = execFileSync(process.execPath, [scriptPath, '--check-ca-files'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.match(okOut, /통과/);

    const deferCliOut = execFileSync(process.execPath, [scriptPath, '--check-ca-files', '--defer-runtime-uid'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.match(deferCliOut, /통과/);

    const uidGidCliOut = execFileSync(process.execPath, [scriptPath, '--check-ca-files', '--container-uid', '100', '--container-gid', '101'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.match(uidGidCliOut, /통과/);

    const onlyUidCli = spawnSync(process.execPath, [scriptPath, '--check-ca-files', '--container-uid', '100'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.equal(onlyUidCli.status, 1);

    const badUidCli = spawnSync(process.execPath, [scriptPath, '--check-ca-files', '--container-uid', 'spring', '--container-gid', '101'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.equal(badUidCli.status, 1);

    const printCertOut = execFileSync(process.execPath, [scriptPath, '--print-sslrootcert'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.equal(printCertOut.trim(), '/app/certs/db/ca.pem');
    const badPrintCert = spawnSync(process.execPath, [scriptPath, '--print-sslrootcert'], {
      env: { ...process.env, ...env, DB_URL: 'jdbc:postgresql://localhost/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem' },
      encoding: 'utf8',
    });
    assert.equal(badPrintCert.status, 1);

    const nestedOkOut = execFileSync(process.execPath, [scriptPath, '--check-ca-files'], {
      env: {
        ...process.env,
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/nested/ca.pem',
      },
      encoding: 'utf8',
    });
    assert.match(nestedOkOut, /통과/);

    const escapeCli = spawnSync(process.execPath, [scriptPath, '--check-ca-files'], {
      env: {
        ...process.env,
        ...env,
        DB_URL: 'jdbc:postgresql://pg.managed.example.com:5432/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/../../etc/passwd',
      },
      encoding: 'utf8',
    });
    assert.equal(escapeCli.status, 1);

    const badCa = spawnSync(process.execPath, [scriptPath, '--check-ca-files'], {
      env: { ...process.env, ...env, DB_SSL_CA_DIR: join(work, 'no-such-dir') },
      encoding: 'utf8',
    });
    assert.equal(badCa.status, 1);

    const badArg = spawnSync(process.execPath, [scriptPath, '--unknown-flag'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.equal(badArg.status, 1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('deploy.sh 관리형 DB 분기: bundled 기본값·pull 전 --check-ca-files·오버레이 결합·부정 변형이 모두 검증된다', () => {
  const source = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(evaluateManagedDbDeployScript(source), []);

  const mutations = [
    ['CA file check removed', source.replace('--check-ca-files --defer-runtime-uid', '')],
    ['Runtime cert path extraction removed', source.replace('if ! CA_CERT_IN_CONTAINER=$(node "$WORKSPACE_DIR/scripts/managed-db-env-check.mjs" --print-sslrootcert); then\n        echo "ERROR: DB_URL 에서 검증된 sslrootcert 경로를 추출하지 못했습니다." >&2\n        exit 1\n    fi', 'CA_CERT_IN_CONTAINER="/app/certs/db/ca.pem"')],
    ['MSYS path conversion bypass removed', source.replace("MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' ", '')],
    ['Runtime CA probe body weakened to true', source.replace('test -f "$1" && test -r "$1" && head -c 1 "$1" >/dev/null', 'true')],
    ['Runtime container mount CA check removed', source.replace('if ! MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL=\'*\' docker run --rm --entrypoint sh -v "${DB_SSL_CA_DIR}:/app/certs/db:ro" "$API_IMAGE_REF" -c \'test -f "$1" && test -r "$1" && head -c 1 "$1" >/dev/null\' _ "$CA_CERT_IN_CONTAINER" >/dev/null 2>&1; then\n        echo "ERROR: API 컨테이너 실행 계정으로 마운트된 CA 인증서(${CA_CERT_IN_CONTAINER})를 읽을 수 없습니다(소유권·권한·userns-remap 확인 필요)." >&2\n        exit 1\n    fi', 'true')],
    ['Overlay omitted', source.replace('COMPOSE_FILES+=(-f docker-compose.managed-db.yml)', '')],
    [
      'Compose config --services fail-closed exit removed',
      source.replace(
        'echo "ERROR: DEPLOY_DB_MODE=managed compose 구성을 해석하지 못했습니다." >&2\n        exit 1',
        'echo "WARN: compose config failed" >&2\n        true',
      ),
    ],
    ['Compose db service guard omitted', source.replace('*"${NL}db${NL}"*)', '*"${NL}other${NL}"*)')],
    [
      'Compose db service fail-closed exit removed',
      source.replace(
        'echo "ERROR: DEPLOY_DB_MODE=managed 에서 번들 db 서비스가 활성화되어 있습니다(COMPOSE_PROFILES 등을 확인하십시오)." >&2\n            exit 1',
        'echo "WARN: db active" >&2\n            true',
      ),
    ],
    [
      'Bundled ps query swallowed with || true',
      source.replace(
        'if ! EXISTING_BUNDLED_DB=$(docker compose -f docker-compose.yml -f docker-compose.prod.yml ps -q db 2>/dev/null); then\n        echo "ERROR: DEPLOY_DB_MODE=managed 사전 점검 중 compose 번들 db 상태를 조회하지 못했습니다." >&2\n        exit 1\n    fi',
        'EXISTING_BUNDLED_DB=$(docker compose -f docker-compose.yml -f docker-compose.prod.yml ps -q db 2>/dev/null || true)',
      ),
    ],
    [
      'Bundled ps query fail-closed exit removed',
      source.replace(
        'echo "ERROR: DEPLOY_DB_MODE=managed 사전 점검 중 compose 번들 db 상태를 조회하지 못했습니다." >&2\n        exit 1',
        'echo "WARN: ps failed" >&2\n        true',
      ),
    ],
    [
      'Named ps query fail-closed exit removed',
      source.replace(
        'echo "ERROR: DEPLOY_DB_MODE=managed 사전 점검 중 Docker 컨테이너 목록을 조회하지 못했습니다." >&2\n        exit 1',
        'echo "WARN: docker ps failed" >&2\n        true',
      ),
    ],
    ['Existing bundled container guard omitted', source.replace('*"${NL}egov-postgres${NL}"*)', '*"${NL}other${NL}"*)')],
    [
      'Pipe grep -q SIGPIPE hazard reintroduced',
      source.replace(
        '    EXISTING_NAMED_DB_MATCH=0\n    case "${NL}${EXISTING_NAMED_DB//$\'\\r\'/}${NL}" in\n        *"${NL}egov-postgres${NL}"*)\n            EXISTING_NAMED_DB_MATCH=1\n            ;;\n    esac\n    if [ -n "$EXISTING_BUNDLED_DB" ] || [ "$EXISTING_NAMED_DB_MATCH" -eq 1 ]; then',
        '    if [ -n "$EXISTING_BUNDLED_DB" ] || printf \'%s\\n\' "$EXISTING_NAMED_DB" | grep -qx \'egov-postgres\'; then',
      ),
    ],
    [
      'Existing bundled container fail-closed exit removed',
      source.replace(
        'echo "ERROR: DEPLOY_DB_MODE=managed 전환 전에 기존 번들 db 컨테이너(egov-postgres)를 중지·백업한 뒤 정리하십시오." >&2\n        exit 1',
        'echo "WARN: egov-postgres exists" >&2\n        true',
      ),
    ],
    ['Unknown mode allowed', source.replace('    echo "ERROR: DEPLOY_DB_MODE 는 bundled 또는 managed 만 허용합니다." >&2\n    exit 1', '    true')],
    ['Preflight moved after pull', (() => {
      const idx = source.indexOf('for v in API_IMAGE_REF FRONTEND_IMAGE_REF');
      const blockStart = source.indexOf('DEPLOY_DB_MODE_EFFECTIVE=');
      const block = source.slice(blockStart, idx);
      return source.slice(0, blockStart) + source.slice(idx) + '\n' + block;
    })()],
  ];
  for (const [label, mutated] of mutations) {
    assert.notEqual(mutated, source, label);
    assert.ok(evaluateManagedDbDeployScript(mutated).length > 0, `${label} 는 red 여야 한다`);
  }

  // 무관한 고정 문자열 파이프(| grep -q) 및 길이가 더 긴 변수 접두어($MANAGED_SERVICES_COUNT)는 오탐하지 않는다.
  assert.deepEqual(evaluateManagedDbDeployScript(`${source}\necho ok | grep -q ok\necho "$MANAGED_SERVICES_COUNT" | grep -q 1\n`), []);
});

test('deploy.sh managed 가드 실동작: docker 조회 실패·db 활성화·기존 egov-postgres 공존은 모두 즉시 exit 1 하고 pull 에 닿지 않는다', () => {
  const bashExe = process.platform === 'win32'
    ? (existsSync('C:\\Program Files\\Git\\bin\\bash.exe') ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash')
    : 'bash';
  const source = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const startMarker = '    if ! MANAGED_SERVICES=$(docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null); then';
  const endMarker = 'else\n    echo "ERROR: DEPLOY_DB_MODE 는 bundled 또는 managed 만 허용합니다." >&2';
  const startIdx = source.indexOf(startMarker);
  const endIdx = source.indexOf(endMarker);
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'managed Docker 가드 블록을 추출할 수 있어야 한다');
  const guardBlock = source.slice(startIdx, endIdx).trimEnd();

  const work = mkdtempSync(join(tmpdir(), 'managed-db-guard-'));
  try {
    const binDir = join(work, 'bin');
    mkdirSync(binDir);
    const fakeDocker = join(binDir, 'docker');
    writeFileSync(
      fakeDocker,
      `#!/bin/sh
case "$*" in
  *"config --services"*)
    [ "$FAKE_CONFIG_FAIL" = "1" ] && exit 1
    printf '%b' "$FAKE_SERVICES"
    exit 0
    ;;
  *"ps -q db"*)
    [ "$FAKE_COMPOSE_PS_FAIL" = "1" ] && exit 1
    printf '%b' "$FAKE_COMPOSE_PS_OUT"
    exit 0
    ;;
  "ps -a --format {{.Names}}"*)
    [ "$FAKE_DOCKER_PS_FAIL" = "1" ] && exit 1
    printf '%b' "$FAKE_DOCKER_PS_OUT"
    exit 0
    ;;
  pull*)
    echo "PULLED:$*" >&2
    exit 99
    ;;
esac
echo "UNEXPECTED_DOCKER:$*" >&2
exit 98
`,
    );
    chmodSync(fakeDocker, 0o755);

    const runGuard = (extraEnv) => {
      const script = [
        'set -euo pipefail',
        'COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.managed-db.yml)',
        guardBlock,
        'echo "GUARD_PASSED"',
      ].join('\n');
      return spawnSync(bashExe, ['-c', script], {
        env: {
          ...process.env,
          PATH: `${binDir}${delimiter}${process.env.PATH}`,
          FAKE_CONFIG_FAIL: '0',
          FAKE_SERVICES: 'api\\nfrontend\\nedge\\n',
          FAKE_COMPOSE_PS_FAIL: '0',
          FAKE_COMPOSE_PS_OUT: '',
          FAKE_DOCKER_PS_FAIL: '0',
          FAKE_DOCKER_PS_OUT: 'egov-api\\n',
          ...extraEnv,
        },
        encoding: 'utf8',
      });
    };

    const ok = runGuard({});
    assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`);
    assert.match(ok.stdout, /GUARD_PASSED/);

    // 부분 일치 이름(egov-postgres-backup)은 오탐하지 않는다.
    const partialOk = runGuard({ FAKE_DOCKER_PS_OUT: 'egov-api\\negov-postgres-backup\\n' });
    assert.equal(partialOk.status, 0, `${partialOk.stdout}\n${partialOk.stderr}`);
    assert.match(partialOk.stdout, /GUARD_PASSED/);

    // 긴 컨테이너 목록(>128KB)에서 파이프 SIGPIPE 없이 첫 줄 egov-postgres 일치를 정확히 차단한다.
    const longContainerFile = join(work, 'long-containers.txt');
    const longLines = ['egov-postgres'];
    for (let i = 0; i < 5000; i += 1) {
      longLines.push(`egov-workload-container-padding-${String(i).padStart(5, '0')}`);
    }
    writeFileSync(longContainerFile, `${longLines.join('\n')}\n`);
    writeFileSync(
      fakeDocker,
      readFileSync(fakeDocker, 'utf8').replace('printf \'%b\' "$FAKE_DOCKER_PS_OUT"', 'if [ -n "$FAKE_DOCKER_PS_FILE" ]; then cat "$FAKE_DOCKER_PS_FILE"; else printf \'%b\' "$FAKE_DOCKER_PS_OUT"; fi'),
    );
    chmodSync(fakeDocker, 0o755);

    const cases = [
      ['docker compose config --services fails', { FAKE_CONFIG_FAIL: '1' }],
      ['db service active in compose', { FAKE_SERVICES: 'api\\nfrontend\\ndb\\n' }],
      ['docker compose ps -q db fails', { FAKE_COMPOSE_PS_FAIL: '1' }],
      ['docker ps -a fails', { FAKE_DOCKER_PS_FAIL: '1' }],
      ['bundled db container exists in compose ps', { FAKE_COMPOSE_PS_OUT: 'abc123def456\\n' }],
      ['egov-postgres exists in docker ps -a', { FAKE_DOCKER_PS_OUT: 'egov-api\\negov-postgres\\n' }],
      ['egov-postgres exists in >128KB docker ps -a list (SIGPIPE regression)', { FAKE_DOCKER_PS_FILE: longContainerFile }],
    ];
    for (const [label, envPatch] of cases) {
      const res = runGuard({ FAKE_DOCKER_PS_FILE: '', ...envPatch });
      assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status} (${res.stdout} / ${res.stderr})`);
      assert.doesNotMatch(res.stdout, /GUARD_PASSED/, label);
      assert.doesNotMatch(res.stderr, /PULLED:/, label);
    }
    const runtimeStart = 'if [ "$DEPLOY_DB_MODE_EFFECTIVE" = "managed" ]; then\n    if ! CA_CERT_IN_CONTAINER=$(node';
    const runtimeEnd = '\n\n# 2. 첨부 저장소 첫 전환 안전장치';
    const runtimeStartIdx = source.indexOf(runtimeStart);
    const runtimeEndIdx = source.indexOf(runtimeEnd);
    assert.ok(runtimeStartIdx >= 0 && runtimeEndIdx > runtimeStartIdx, 'runtime 마운트 읽기 검사 블록을 추출할 수 있어야 한다');
    const runtimeBlock = source.slice(runtimeStartIdx, runtimeEndIdx).trimEnd();
    const repoScriptsDir = fileURLToPath(new URL('..', import.meta.url));
    const runtimeCaDir = join(work, 'runtime-ca');
    mkdirSync(runtimeCaDir);
    writeFileSync(join(runtimeCaDir, 'ca.pem'), 'runtime-cert');
    chmodSync(runtimeCaDir, 0o755);
    chmodSync(join(runtimeCaDir, 'ca.pem'), 0o644);
    const fakeInspector = join(work, 'inspect-docker-argv.mjs');
    writeFileSync(
      fakeInspector,
      `import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const entrypointIdx = args.indexOf('--entrypoint');
const mountIdx = args.indexOf('-v');
const cmdIdx = args.indexOf('-c');
const certArg = args[args.length - 1];
if (
  entrypointIdx < 0 || args[entrypointIdx + 1] !== 'sh' ||
  mountIdx < 0 || args[mountIdx + 1] !== process.env.EXPECTED_MOUNT ||
  cmdIdx < 0 || cmdIdx + 3 >= args.length || args[cmdIdx + 2] !== '_' ||
  certArg !== '/app/certs/db/ca.pem'
) {
  console.error('UNEXPECTED_NATIVE_ARGV:', JSON.stringify(args));
  process.exit(98);
}
const probeBody = args[cmdIdx + 1];
const relCert = certArg.slice('/app/certs/db/'.length);
const hostCert = resolve(process.env.HOST_CA_DIR, relCert);
const probed = spawnSync(process.env.FAKE_SH_BIN, ['-c', probeBody, '_', hostCert], { encoding: 'utf8' });
process.exit(probed.status ?? 1);
`,
    );
    writeFileSync(
      fakeDocker,
      `#!/bin/sh
exec "$FAKE_NODE_BIN" "$FAKE_DOCKER_INSPECTOR" "$@"
`,
    );
    chmodSync(fakeDocker, 0o755);
    const runRuntimeGuard = (blockText = runtimeBlock, overrideUrl = VALID.DB_URL) => {
      const script = ['set -euo pipefail', blockText, 'echo "RUNTIME_PASSED"'].join('\n');
      return spawnSync(bashExe, ['-c', script], {
        env: {
          ...process.env,
          PATH: `${binDir}${delimiter}${process.env.PATH}`,
          WORKSPACE_DIR: repoScriptsDir,
          DEPLOY_DB_MODE_EFFECTIVE: 'managed',
          API_IMAGE_REF: 'registry.example.org/app/api@sha256:0000000000000000000000000000000000000000000000000000000000000000',
          DB_URL: overrideUrl,
          DB_USERNAME: VALID.DB_USERNAME,
          DB_PASSWORD: VALID.DB_PASSWORD,
          DB_SSL_CA_DIR: runtimeCaDir,
          FAKE_NODE_BIN: process.execPath,
          FAKE_DOCKER_INSPECTOR: fakeInspector,
          FAKE_SH_BIN: bashExe,
          HOST_CA_DIR: runtimeCaDir,
          EXPECTED_MOUNT: `${runtimeCaDir}:/app/certs/db:ro`,
        },
        encoding: 'utf8',
      });
    };
    const runtimeOk = runRuntimeGuard();
    assert.equal(runtimeOk.status, 0, `${runtimeOk.stdout}\n${runtimeOk.stderr}`);
    assert.match(runtimeOk.stdout, /RUNTIME_PASSED/);
    assert.equal(runRuntimeGuard(runtimeBlock, 'jdbc:postgresql://localhost/egovdb?sslmode=verify-full&sslrootcert=/app/certs/db/ca.pem').status, 1);

    // 실제 -c 프로브 명령이 부재·디렉터리·비읽기 파일을 거부하고, 본문을 true 로 약화하면 통과하는지 행동으로 검증한다.
    rmSync(join(runtimeCaDir, 'ca.pem'));
    assert.equal(runRuntimeGuard().status, 1);
    const weakenedBlock = runtimeBlock.replace('test -f "$1" && test -r "$1" && head -c 1 "$1" >/dev/null', 'true');
    assert.notEqual(weakenedBlock, runtimeBlock);
    assert.equal(runRuntimeGuard(weakenedBlock).status, 0);

    mkdirSync(join(runtimeCaDir, 'ca.pem'));
    assert.equal(runRuntimeGuard().status, 1);
    rmSync(join(runtimeCaDir, 'ca.pem'), { recursive: true, force: true });

    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      writeFileSync(join(runtimeCaDir, 'ca.pem'), 'runtime-cert');
      chmodSync(join(runtimeCaDir, 'ca.pem'), 0o000);
      assert.equal(runRuntimeGuard().status, 1);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('deploy.sh edge 메모리 사전 검사 실동작: 상한이 /tmp + 32MiB 보다 작거나 구성을 읽지 못하면 pull 전에 exit 1 한다', (t) => {
  const bashExe = process.platform === 'win32' && existsSync('C:\\Program Files\\Git\\bin\\bash.exe')
    ? 'C:\\Program Files\\Git\\bin\\bash.exe'
    : 'bash';
  const MIB = 1024 * 1024;
  const tmp = size => `/tmp:rw,noexec,nosuid,nodev${size ? `,size=${size}` : ''},mode=1777`;
  const edgeConfig = (memLimit, tmpfs = [tmp('128m'), '/var/cache/nginx:rw,noexec,size=64m,mode=0755']) =>
    JSON.stringify({ services: { edge: { ...(memLimit === undefined ? {} : { mem_limit: memLimit }), tmpfs } } });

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

test('deploy.sh provenance 검증 실동작: gh 누락·저장소 불명·attestation 실패는 모두 pull 전에 exit 1 하고 통과 시 두 이미지를 검증 후 pull 한다', () => {
  const bashExe = process.platform === 'win32' && existsSync('C:\\Program Files\\Git\\bin\\bash.exe')
    ? 'C:\\Program Files\\Git\\bin\\bash.exe'
    : 'bash';
  const source = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('if ! command -v gh >/dev/null 2>&1; then');
  const end = source.indexOf('\n\nfor v in API_IMAGE_REF FRONTEND_IMAGE_REF; do');
  const loopEnd = source.indexOf('\n\nAPI_RELEASE_REVISION=$(');
  assert.ok(start >= 0 && end > start && loopEnd > end, 'provenance + pull 블록을 추출할 수 있어야 한다');
  const block = source.slice(start, loopEnd);

  const apiDigest = 'ghcr.io/lkindo/egov-api@sha256:' + 'a'.repeat(64);
  const webDigest = 'ghcr.io/lkindo/egov-frontend@sha256:' + 'b'.repeat(64);
  const work = mkdtempSync(join(tmpdir(), 'deploy-provenance-'));
  const toBashPath = (p) => (process.platform === 'win32'
    ? p.replace(/^([A-Za-z]):/u, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/')
    : p);
  try {
    const binDir = join(work, 'bin');
    const repoOk = join(work, 'repo-ok');
    const repoBad = join(work, 'repo-bad');
    mkdirSync(binDir);
    mkdirSync(repoOk);
    mkdirSync(repoBad);
    execFileSync('git', ['-C', repoOk, 'init', '-q']);
    execFileSync('git', ['-C', repoOk, 'remote', 'add', 'origin', 'https://github.com/lkindo/egov-enterprise.git']);
    execFileSync('git', ['-C', repoBad, 'init', '-q']);
    execFileSync('git', ['-C', repoBad, 'remote', 'add', 'origin', 'https://example.com/private/repo.git']);
    const logPath = join(work, 'calls.log');

    writeFileSync(join(binDir, 'gh'), `#!/bin/sh
printf 'GH:%s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  *"$FAIL_ATTEST_REF"*)
    exit 1
    ;;
esac
exit 0
`);
    chmodSync(join(binDir, 'gh'), 0o755);

    writeFileSync(join(binDir, 'docker'), `#!/bin/sh
printf 'DOCKER:%s\\n' "$*" >> "$CALL_LOG"
exit 0
`);
    chmodSync(join(binDir, 'docker'), 0o755);

    const runBlock = (extraEnv = {}, { workspace = repoOk, hideGh = false } = {}) => {
      writeFileSync(logPath, '');
      const res = spawnSync(bashExe, ['-c', [
        'set -euo pipefail',
        `export PATH="${toBashPath(binDir)}:$PATH"`,
        hideGh ? 'command() { if [ "$1" = "-v" ] && [ "$2" = "gh" ]; then return 1; fi; builtin command "$@"; }' : '',
        `WORKSPACE_DIR="${toBashPath(workspace)}"`,
        `API_IMAGE_REF="${apiDigest}"`,
        `FRONTEND_IMAGE_REF="${webDigest}"`,
        block,
        'echo PROVENANCE_OK',
      ].join('\n')], {
        env: {
          ...process.env,
          CALL_LOG: toBashPath(logPath),
          FAIL_ATTEST_REF: 'none',
          DEPLOY_ATTESTATION_REPO: '',
          ...extraEnv,
        },
        encoding: 'utf8',
      });
      return { res, calls: readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) };
    };

    const pass = runBlock();
    assert.equal(pass.res.status, 0, `${pass.res.stdout}\n${pass.res.stderr}`);
    assert.match(pass.res.stdout, /PROVENANCE_OK/);
    assert.deepEqual(pass.calls, [
      `GH:attestation verify oci://${apiDigest} --repo lkindo/egov-enterprise --signer-workflow lkindo/egov-enterprise/.github/workflows/release.yml --bundle-from-oci`,
      `DOCKER:pull ${apiDigest}`,
      `GH:attestation verify oci://${webDigest} --repo lkindo/egov-enterprise --signer-workflow lkindo/egov-enterprise/.github/workflows/release.yml --bundle-from-oci`,
      `DOCKER:pull ${webDigest}`,
    ]);

    const missingGh = runBlock({}, { hideGh: true });
    assert.equal(missingGh.res.status, 1);
    assert.match(missingGh.res.stderr, /gh CLI가 필요합니다/);
    assert.deepEqual(missingGh.calls, []);

    const badRepo = runBlock({}, { workspace: repoBad });
    assert.equal(badRepo.res.status, 1);
    assert.match(badRepo.res.stderr, /검증 대상 저장소/);
    assert.deepEqual(badRepo.calls, []);

    const failedAttest = runBlock({ FAIL_ATTEST_REF: webDigest });
    assert.equal(failedAttest.res.status, 1);
    assert.match(failedAttest.res.stderr, /FRONTEND_IMAGE_REF.*attestation 검증에 실패/);
    assert.ok(!failedAttest.calls.includes(`DOCKER:pull ${webDigest}`), 'attestation 실패 이미지는 pull 하지 않는다');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
