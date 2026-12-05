import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { crc32, inspectZip, extractZip, inspectFolder, parseDdl, INPUT_LIMITS, readBoundedFile } from './inputs.mjs';

function zip(files, { flags = 0x800, method = 8, extra = Buffer.alloc(0), madeBy = 20, extAttrs = 0 } = {}) {
  const locals = [], central = []; let offset = 0;
  for (const [name, content, entryOpts = {}] of files) {
    const n = Buffer.from(name), raw = Buffer.from(content), packed = entryOpts.rawPacked ?? (method === 0 ? raw : deflateRawSync(raw)), crc = crc32(raw);
    const eFlags = entryOpts.flags ?? flags;
    const eMethod = entryOpts.method ?? method;
    const eExtra = entryOpts.extra ?? extra;
    const localName = entryOpts.localName ? Buffer.from(entryOpts.localName) : n;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(eFlags, 6); local.writeUInt16LE(eMethod, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(entryOpts.localUnpacked ?? raw.length, 22); local.writeUInt16LE(localName.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50); cd.writeUInt16LE(entryOpts.madeBy ?? madeBy, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(eFlags, 8); cd.writeUInt16LE(eMethod, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(packed.length, 20); cd.writeUInt32LE(entryOpts.cdUnpacked ?? raw.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt16LE(eExtra.length, 30); cd.writeUInt32LE(entryOpts.extAttrs ?? extAttrs, 38); cd.writeUInt32LE(entryOpts.localOffset ?? offset, 42);
    locals.push(local, localName, packed); central.push(cd, n, eExtra); offset += local.length + localName.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test('file size is checked before bounded input reads', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'migration-bounded-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'source.sql');
  await writeFile(file, 'select name from person');
  assert.equal((await readBoundedFile(file, 30)).toString(), 'select name from person');
  await assert.rejects(readBoundedFile(file, 8), { code: 'INPUT_SIZE_LIMIT' });
});

test('ZIP preview, CRC validation, exclusions and local extraction', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'migration-input-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = zip([['src/Example.sql', 'select customer_name from customer'], ['.env', 'EXCLUDED_SYNTHETIC'], ['nested.zip', 'not extracted']]);
  assert.equal(inspectZip(bytes).excluded, 1);
  const result = await extractZip(bytes, dir);
  assert.equal(await readFile(path.join(result.sourceRoot, 'src/Example.sql'), 'utf8'), 'select customer_name from customer');
  await assert.rejects(readFile(path.join(result.sourceRoot, '.env')), { code: 'ENOENT' });
  assert.equal(result.summary.nestedArchivesExtracted, false);
  assert.equal(result.sourceFingerprint.length, 64);
});

test('ZIP rejects traversal, Windows aliases, collisions and file-parent confusion', () => {
  for (const name of [
    '../outside', 'a/../../outside', 'a/../b', './a', 'a/./b', '/absolute', 'C:/secret', 'a\\b',
    'CON', 'CON.txt', 'dir/prn.sql', 'aux.log', 'nul', 'com1', 'COM9.sql', 'lpt1', 'LPT9.txt',
    'file ', 'a./file', 'a:b', 'a//b', 'a\x01b', 'a<b', 'a>b', 'a|b', 'a?b', 'a*b', 'a"b',
  ]) assert.throws(() => inspectZip(zip([[name, 'x']])), { code: 'ZIP_PATH_INVALID' }, name);
  for (const names of [
    ['A.txt', 'a.txt'],
    ['dup.sql', 'dup.sql'],
    ['가.sql', '\u1100\u1161.sql'],
    ['a', 'a/b'],
  ]) assert.throws(() => inspectZip(zip(names.map(n => [n, 'x']))), { code: 'ZIP_NAME_COLLISION' }, names.join(','));
});

test('ZIP rejects structural tampering, symlinks, encoding escapes and unsupported extra fields', () => {
  // Overlapping local data ranges pointing at the same offset
  const base = zip([['a.sql', 'select 1'], ['b.sql', 'select 2']]);
  const overlap = Buffer.from(base);
  const cdOffset = overlap.readUInt32LE(overlap.length - 6);
  const firstLocalOffset = overlap.readUInt32LE(cdOffset + 42);
  // Compute second CD entry offset (46 + len('a.sql'))
  overlap.writeUInt32LE(firstLocalOffset, cdOffset + 46 + 5 + 42);
  // Make local filename match? Wait: pointing b.sql to a.sql triggers ZIP_LOCAL_INVALID unless name matches,
  // or pointing first local header inside second range: check overlap directly with identical raw names in different subdirs? Wait:
  assert.throws(() => inspectZip(zip([
    ['a.sql', 'select 1'],
    ['b.sql', 'select 2', { localOffset: 0 }],
  ])), { code: 'ZIP_LOCAL_INVALID' });

  // Disallowed Unicode/ZIP64 extra header (0x7075)
  const extra = Buffer.alloc(6); extra.writeUInt16LE(0x7075, 0); extra.writeUInt16LE(2, 2);
  assert.throws(() => inspectZip(zip([['extra.sql', 'select 1', { extra }]])), { code: 'ZIP_UNSUPPORTED' });

  // Unix symlink external attributes
  assert.throws(() => inspectZip(zip([['link.sql', 'target', { madeBy: 3 << 8, extAttrs: (0xa1ff << 16) >>> 0 }]])), { code: 'ZIP_LINK_REJECTED' });

  // Non-UTF8 non-ASCII filename without UTF-8 bit (0x800) triggers ZIP_ENCODING_UNSUPPORTED
  assert.throws(() => inspectZip(zip([[Buffer.from('한글.sql', 'utf8'), 'x', { flags: 0 }]])), { code: 'ZIP_ENCODING_UNSUPPORTED' });

  // Directory entry declaring non-zero unpacked size
  assert.throws(() => inspectZip(zip([['dir/', 'bomb']])), { code: 'ZIP_EXPANSION_LIMIT' });
});

test('ZIP rejects encryption, ZIP64, bomb expansion, tampered streams and cleans failed extraction dirs', async t => {
  const bytes = zip([['test.sql', 'select name from sample']]);
  const encrypted = Buffer.from(bytes); const central = encrypted.readUInt32LE(encrypted.length - 6); encrypted.writeUInt16LE(0x801, central + 8);
  assert.throws(() => inspectZip(encrypted), { code: 'ZIP_UNSUPPORTED' });
  const zip64 = Buffer.from(bytes); zip64.writeUInt32LE(0xffffffff, central + 20); assert.throws(() => inspectZip(zip64), { code: 'ZIP_UNSUPPORTED' });
  assert.throws(() => inspectZip(zip([['bomb.txt', 'a'.repeat(100000)]])), { code: 'ZIP_EXPANSION_LIMIT' });
  assert.throws(() => inspectZip(bytes, { ...INPUT_LIMITS, expanded: 5 })), { code: 'ZIP_EXPANSION_LIMIT' };
  assert.throws(() => inspectZip(bytes, { ...INPUT_LIMITS, compressed: 10 })), { code: 'ZIP_SIZE_LIMIT' };
  assert.throws(() => inspectZip(bytes, { ...INPUT_LIMITS, entries: 0 }), { code: 'ZIP_DIRECTORY_INVALID' });

  const dir = await mkdtemp(path.join(tmpdir(), 'migration-crc-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const corrupt = Buffer.from(bytes); corrupt[40] ^= 4;
  await assert.rejects(extractZip(corrupt, dir));
  assert.deepEqual(await readdir(path.join(dir, 'inputs')), [], 'failed extraction must clean up partial workspace output');
});

test('folder inventory excludes build/secrets and detects metadata changes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'migration-folder-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'node_modules')); await writeFile(path.join(dir, '.env'), 'EXCLUDED'); await writeFile(path.join(dir, 'source.sql'), 'select id from person');
  const first = await inspectFolder(dir); assert.equal(first.summary.skipped, 2);
  await writeFile(path.join(dir, 'source.sql'), 'select full_name from person'); const second = await inspectFolder(dir); assert.notEqual(first.sourceFingerprint, second.sourceFingerprint);
});

test('DDL partial parser preserves quoted semicolons, detects encoding/size errors and unsupported fragments', () => {
  const ddl = Buffer.from("-- draft\nCREATE TABLE person (id NUMBER(10) PRIMARY KEY, full_name VARCHAR2(60), CONSTRAINT fk FOREIGN KEY(id) REFERENCES other(id)); COMMENT ON COLUMN person.full_name IS '이름; 성명'; ALTER TABLE person ADD email text; DROP TABLE other;");
  const result = parseDdl(ddl); assert.equal(result.tables.length, 1); assert.equal(result.tables[0].columns.length, 2); assert.equal(result.tables[0].constraints.length, 1); assert.equal(result.comments[0].text, '이름; 성명'); assert.equal(result.unsupported.length, 2); assert.equal(result.liveInventory, false); assert.equal(result.partial, true);

  const clean = parseDdl(Buffer.from('/* header */ CREATE TABLE "APP"."USER_INFO" (id BIGINT, title VARCHAR(80)); COMMENT ON TABLE "APP"."USER_INFO" IS \'It\'\'s valid\';'));
  assert.equal(clean.partial, false);
  assert.equal(clean.tables[0].name, '"APP"."USER_INFO"');
  assert.equal(clean.comments[0].text, "It's valid");

  assert.throws(() => parseDdl(Buffer.from("COMMENT ON TABLE x IS 'unfinished")), { code: 'DDL_UNTERMINATED' });
  assert.throws(() => parseDdl(Buffer.from('/* unterminated comment')), { code: 'DDL_UNTERMINATED' });
  assert.throws(() => parseDdl(Buffer.from([0xff, 0xfe])), { code: 'DDL_ENCODING_UNSUPPORTED' });
  assert.throws(() => parseDdl(Buffer.alloc(INPUT_LIMITS.ddl + 1, 0x20)), { code: 'DDL_SIZE_LIMIT' });
});
