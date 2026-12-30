#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateMigrationClassMeasurements } from './migration-profile-provenance.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultProfilePath = join(repoRoot, 'config', 'migration-test-duration-profile.json');

function walkJavaFiles(root, current = root, files = []) {
  for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) walkJavaFiles(root, path, files);
    else if (entry.isFile() && entry.name.endsWith('.java')) files.push(path);
  }
  return files;
}

function walkFiles(current, files = []) {
  if (!existsSync(current)) return files;
  for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) walkFiles(path, files);
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

export function discoverMigrationTestClasses(root = repoRoot) {
  const sourceRoot = join(root, 'migration-tool', 'src', 'test', 'java');
  if (!existsSync(sourceRoot)) throw new Error(`migration test source root is missing: ${relative(root, sourceRoot)}`);
  return walkJavaFiles(sourceRoot).flatMap((file) => {
    const className = basename(file, '.java');
    if (!/(?:Test|Tests|IntegrationTest)$/.test(className)) return [];
    const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const packageName = source.match(/^package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/m)?.[1];
    if (!packageName) throw new Error(`migration test has no literal package declaration: ${relative(root, file)}`);
    return [`${packageName}.${className}`];
  }).sort();
}

export function loadMigrationDurationProfile(path = defaultProfilePath) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function validateMigrationDurationProfile(profile, classes = discoverMigrationTestClasses()) {
  const errors = validateMigrationClassMeasurements(profile);
  if (profile?.schemaVersion !== 1) errors.push('duration profile schemaVersion must be 1');
  if (profile?.shardCount !== 3) errors.push('duration profile shardCount must be exactly 3');
  if (!Number.isInteger(profile?.source?.runId) || profile.source.runId <= 0) errors.push('duration profile source.runId must be a positive integer');
  if (!/^[a-f0-9]{40}$/.test(profile?.source?.commit ?? '')) errors.push('duration profile source.commit must be a full lowercase SHA');
  const durations = profile?.durationsMs;
  if (!durations || typeof durations !== 'object' || Array.isArray(durations)) {
    errors.push('duration profile durationsMs must be an object');
    return errors;
  }
  const keys = Object.keys(durations).sort();
  const missing = classes.filter((name) => !Object.hasOwn(durations, name));
  const stale = keys.filter((name) => !classes.includes(name));
  if (missing.length) errors.push(`duration profile is missing test classes: ${missing.join(', ')}`);
  if (stale.length) errors.push(`duration profile contains stale test classes: ${stale.join(', ')}`);
  for (const [name, duration] of Object.entries(durations)) {
    if (!Number.isInteger(duration) || duration <= 0) errors.push(`duration must be a positive integer for ${name}`);
  }
  return errors;
}

export function buildMigrationShardPlan(profile, classes = discoverMigrationTestClasses()) {
  const errors = validateMigrationDurationProfile(profile, classes);
  if (errors.length) throw new Error(errors.join('\n'));
  const shards = Array.from({ length: profile.shardCount }, (_, index) => ({
    shard: `${index + 1}/${profile.shardCount}`,
    durationMs: 0,
    classes: [],
  }));
  const ordered = [...classes].sort((left, right) => profile.durationsMs[right] - profile.durationsMs[left]
    || left.localeCompare(right));
  for (const className of ordered) {
    const target = [...shards].sort((left, right) => left.durationMs - right.durationMs
      || left.shard.localeCompare(right.shard))[0];
    target.classes.push(className);
    target.durationMs += profile.durationsMs[className];
  }
  for (const shard of shards) shard.classes.sort();
  return shards;
}

export function parseShard(value, shardCount) {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? '');
  if (!match || Number(match[2]) !== shardCount || Number(match[1]) < 1 || Number(match[1]) > shardCount) {
    throw new Error(`invalid migration shard '${value ?? ''}'; expected 1/${shardCount}..${shardCount}/${shardCount}`);
  }
  return Number(match[1]) - 1;
}

export function migrationShardGradleArguments(shard, profile = loadMigrationDurationProfile(), classes = discoverMigrationTestClasses()) {
  const plan = buildMigrationShardPlan(profile, classes);
  const selected = plan[parseShard(shard, profile.shardCount)];
  return [
    ':migration-tool:test',
    '--no-daemon',
    '--warning-mode', 'fail',
    '--console=plain',
    '-Dfile.encoding=UTF-8',
    ...selected.classes.flatMap((className) => ['--tests', className]),
  ];
}

// Zero-skip enforcement targets the Linux CI shard environment (some POSIX-only tests use assumptions on Windows).
function skipXmlWhitespaceAndComments(xml, startIndex, file) {
  let i = startIndex;
  while (i < xml.length) {
    while (i < xml.length && /\s/.test(xml[i])) i += 1;
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end < 0) {
        throw new Error(`migration shard XML has unclosed comment: ${file}`);
      }
      i = end + 3;
      continue;
    }
    if (xml.startsWith('-->', i)) {
      throw new Error(`migration shard XML has stray comment close: ${file}`);
    }
    break;
  }
  return i;
}

function scanOpeningTag(xml, startIndex, file) {
  let quote = null;
  for (let i = startIndex; i < xml.length; i += 1) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      const selfClosing = xml[i - 1] === '/';
      return {
        raw: xml.slice(startIndex, selfClosing ? i - 1 : i),
        selfClosing,
        endIndex: i + 1,
      };
    }
  }
  throw new Error(`migration shard XML has unclosed tag: ${file}`);
}

function parseXmlAttributes(attrText, file) {
  const attrs = new Map();
  const re = /\s*([A-Za-z_][A-Za-z0-9._:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  let pos = 0;
  while (pos < attrText.length) {
    while (pos < attrText.length && /\s/.test(attrText[pos])) pos += 1;
    if (pos >= attrText.length) break;
    re.lastIndex = pos;
    const match = re.exec(attrText);
    if (!match) {
      throw new Error(`migration shard XML has malformed attributes: ${file}`);
    }
    const name = match[1];
    if (attrs.has(name)) {
      throw new Error(`migration shard XML has duplicate attribute '${name}': ${file}`);
    }
    attrs.set(name, match[2] ?? match[3]);
    pos = re.lastIndex;
  }
  return attrs;
}

function parseCountAttribute(attrs, name, file) {
  const raw = attrs.get(name);
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(`migration shard XML missing valid '${name}' count: ${file}`);
  }
  return Number(raw);
}

function parseSuiteCounts(xmlFile, expectedOuterClass) {
  const xml = readFileSync(xmlFile, 'utf8').replace(/^\uFEFF/, '');
  let i = 0;
  while (i < xml.length && /\s/.test(xml[i])) i += 1;
  if (xml.startsWith('<?xml', i)) {
    const declEnd = xml.indexOf('?>', i + 5);
    if (declEnd < 0) {
      throw new Error(`migration shard XML has unclosed XML declaration: ${xmlFile}`);
    }
    i = declEnd + 2;
  }
  i = skipXmlWhitespaceAndComments(xml, i, xmlFile);
  if (xml.startsWith('<!DOCTYPE', i) || xml.startsWith('<![CDATA[', i)) {
    throw new Error(`migration shard XML has unsupported prolog before <testsuite>: ${xmlFile}`);
  }
  if (!/^<testsuite(?:\s|\/|>)/.test(xml.slice(i))) {
    throw new Error(`migration shard XML root must be a single <testsuite>: ${xmlFile}`);
  }
  const openTag = scanOpeningTag(xml, i + '<testsuite'.length, xmlFile);
  const attrs = parseXmlAttributes(openTag.raw, xmlFile);
  const tests = parseCountAttribute(attrs, 'tests', xmlFile);
  const skipped = parseCountAttribute(attrs, 'skipped', xmlFile);
  const failures = parseCountAttribute(attrs, 'failures', xmlFile);
  const errors = parseCountAttribute(attrs, 'errors', xmlFile);
  if (skipped > 0) {
    throw new Error(`migration shard XML has skipped tests (skipped=${skipped}, tests=${tests}): ${xmlFile}`);
  }
  if (failures > 0 || errors > 0) {
    throw new Error(`migration shard XML has failures (failures=${failures}, errors=${errors}, tests=${tests}): ${xmlFile}`);
  }
  i = openTag.endIndex;
  if (openTag.selfClosing) {
    const tail = skipXmlWhitespaceAndComments(xml, i, xmlFile);
    if (tail !== xml.length) {
      throw new Error(`migration shard XML has trailing content after <testsuite/>: ${xmlFile}`);
    }
    if (tests !== 0) {
      throw new Error(`migration shard XML declared tests=${tests} does not match actual <testcase> count 0: ${xmlFile}`);
    }
    return 0;
  }

  const stack = ['testsuite'];
  let actualTestcases = 0;
  while (i < xml.length && stack.length > 0) {
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i + 9);
      if (end < 0) {
        throw new Error(`migration shard XML has unclosed CDATA section: ${xmlFile}`);
      }
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end < 0) {
        throw new Error(`migration shard XML has unclosed comment: ${xmlFile}`);
      }
      i = end + 3;
      continue;
    }
    if (xml.startsWith('</', i)) {
      const end = xml.indexOf('>', i + 2);
      if (end < 0) {
        throw new Error(`migration shard XML has unclosed closing tag: ${xmlFile}`);
      }
      const closeName = xml.slice(i + 2, end).trim();
      if (!/^[A-Za-z_][A-Za-z0-9._:-]*$/.test(closeName) || stack[stack.length - 1] !== closeName) {
        throw new Error(`migration shard XML has mismatched or unclosed tag '</${closeName}>': ${xmlFile}`);
      }
      stack.pop();
      i = end + 1;
      continue;
    }
    if (xml[i] === '<') {
      if (xml.startsWith('<!', i) || xml.startsWith('<?', i)) {
        throw new Error(`migration shard XML has unsupported markup inside <testsuite>: ${xmlFile}`);
      }
      const nameMatch = /^<([A-Za-z_][A-Za-z0-9._:-]*)(?=[\s/>])/.exec(xml.slice(i));
      if (!nameMatch) {
        throw new Error(`migration shard XML has malformed opening tag: ${xmlFile}`);
      }
      const tagName = nameMatch[1];
      if (tagName === 'testsuite') {
        throw new Error(`migration shard XML has nested or multiple <testsuite> elements: ${xmlFile}`);
      }
      if (tagName === 'skipped' || tagName === 'failure' || tagName === 'error') {
        throw new Error(`migration shard XML contains <skipped>, <failure>, or <error> element: ${xmlFile}`);
      }
      const tag = scanOpeningTag(xml, i + 1 + tagName.length, xmlFile);
      const tagAttrs = parseXmlAttributes(tag.raw, xmlFile);
      if (tagName === 'testcase') {
        if (stack.length !== 1 || stack[0] !== 'testsuite') {
          throw new Error(`migration shard XML has <testcase> outside <testsuite>: ${xmlFile}`);
        }
        const className = tagAttrs.get('classname');
        if (!className || (className !== expectedOuterClass && !className.startsWith(`${expectedOuterClass}$`))) {
          throw new Error(`migration shard XML testcase classname '${className ?? ''}' does not match '${expectedOuterClass}': ${xmlFile}`);
        }
        actualTestcases += 1;
      }
      if (!tag.selfClosing) stack.push(tagName);
      i = tag.endIndex;
      continue;
    }
    const nextLt = xml.indexOf('<', i);
    const textEnd = nextLt < 0 ? xml.length : nextLt;
    const text = xml.slice(i, textEnd);
    if (text.includes('-->') || text.includes(']]>')) {
      throw new Error(`migration shard XML has stray terminator in text: ${xmlFile}`);
    }
    i = textEnd;
  }
  if (stack.length !== 0) {
    throw new Error(`migration shard XML is unclosed (open tag '${stack[stack.length - 1]}'): ${xmlFile}`);
  }
  const tail = skipXmlWhitespaceAndComments(xml, i, xmlFile);
  if (tail !== xml.length) {
    throw new Error(`migration shard XML has trailing content after </testsuite>: ${xmlFile}`);
  }
  if (actualTestcases !== tests) {
    throw new Error(`migration shard XML declared tests=${tests} does not match actual <testcase> count ${actualTestcases}: ${xmlFile}`);
  }
  return tests;
}

function decodeJavaUnicodeEscapes(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    if (source[i] !== '\\') {
      out += source[i];
      i += 1;
      continue;
    }
    let slashEnd = i;
    while (slashEnd < source.length && source[slashEnd] === '\\') slashEnd += 1;
    const count = slashEnd - i;
    if (count % 2 === 1 && source[slashEnd] === 'u') {
      let uEnd = slashEnd;
      while (uEnd < source.length && source[uEnd] === 'u') uEnd += 1;
      const hex = source.slice(uEnd, uEnd + 4);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += '\\'.repeat(count - 1) + String.fromCharCode(parseInt(hex, 16));
        i = uEnd + 4;
        continue;
      }
    }
    out += source.slice(i, slashEnd);
    i = slashEnd;
  }
  return out;
}

function maskJavaCode(source) {
  const output = source.split('');
  let state = 'code';
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];
    const third = source[i + 2];
    if (state === 'line') {
      if (c === '\n') state = 'code';
      else output[i] = ' ';
      continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        output[i] = output[i + 1] = ' ';
        i += 1;
        state = 'code';
      } else if (c !== '\n' && c !== '\r') output[i] = ' ';
      continue;
    }
    if (state === 'string' || state === 'char') {
      if (c === '\\') {
        output[i] = ' ';
        if (i + 1 < output.length) output[i + 1] = ' ';
        i += 1;
      } else if ((state === 'string' && c === '"') || (state === 'char' && c === "'")) {
        output[i] = ' ';
        state = 'code';
      } else if (c !== '\n' && c !== '\r') output[i] = ' ';
      continue;
    }
    if (state === 'text-block') {
      if (c === '"' && next === '"' && third === '"') {
        output[i] = output[i + 1] = output[i + 2] = ' ';
        i += 2;
        state = 'code';
      } else if (c !== '\n' && c !== '\r') output[i] = ' ';
      continue;
    }
    if (c === '/' && next === '/') {
      output[i] = output[i + 1] = ' ';
      i += 1;
      state = 'line';
    } else if (c === '/' && next === '*') {
      output[i] = output[i + 1] = ' ';
      i += 1;
      state = 'block';
    } else if (c === '"' && next === '"' && third === '"') {
      output[i] = output[i + 1] = output[i + 2] = ' ';
      i += 2;
      state = 'text-block';
    } else if (c === '"') {
      output[i] = ' ';
      state = 'string';
    } else if (c === "'") {
      output[i] = ' ';
      state = 'char';
    }
  }
  return output.join('');
}

function stripOuterParens(expr) {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < current.length; i += 1) {
      if (current[i] === '(') depth += 1;
      else if (current[i] === ')') depth -= 1;
      if (depth === 0 && i < current.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    current = current.slice(1, -1).trim();
  }
  return current;
}

export function hasDisabledWithoutDocker(source) {
  const code = maskJavaCode(decodeJavaUnicodeEscapes(source));
  const re = /@\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)*Testcontainers\b/g;
  let match;
  while ((match = re.exec(code)) !== null) {
    let cursor = re.lastIndex;
    while (cursor < code.length && /\s/.test(code[cursor])) cursor += 1;
    if (code[cursor] !== '(') continue;
    let depth = 0;
    let end = -1;
    for (let i = cursor; i < code.length; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return true;
    const inner = code.slice(cursor + 1, end);
    const args = [];
    let argDepth = 0;
    let start = 0;
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === '(' || inner[i] === '{') argDepth += 1;
      else if (inner[i] === ')' || inner[i] === '}') argDepth -= 1;
      else if (inner[i] === ',' && argDepth === 0) {
        args.push(inner.slice(start, i));
        start = i + 1;
      }
    }
    args.push(inner.slice(start));
    for (const arg of args) {
      const kv = /^\s*disabledWithoutDocker\s*=\s*([\s\S]+?)\s*$/.exec(arg);
      if (kv && stripOuterParens(kv[1]) !== 'false') return true;
    }
  }
  return false;
}

export function verifyMigrationTestSourcesNoDockerSkip(root = repoRoot) {
  const sourceRoot = join(root, 'migration-tool', 'src', 'test', 'java');
  if (!existsSync(sourceRoot)) throw new Error(`migration test source root is missing: ${relative(root, sourceRoot)}`);
  for (const file of walkJavaFiles(sourceRoot)) {
    if (hasDisabledWithoutDocker(readFileSync(file, 'utf8'))) {
      throw new Error(`migration test must not use @Testcontainers(disabledWithoutDocker != false): ${relative(root, file)}`);
    }
  }
}

export function verifyMigrationShardResults(selectedClasses, resultRoot) {
  const xmlFiles = walkFiles(resultRoot)
    .filter((file) => /^TEST-(.+?)(?:\$.*)?\.xml$/.test(basename(file)));
  const testsByClass = new Map();
  const actual = [...new Set(xmlFiles
    .map((file) => basename(file).match(/^TEST-(.+?)(?:\$.*)?\.xml$/)?.[1])
    .filter(Boolean))].sort();
  const expected = [...selectedClasses].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    const missing = expected.filter((name) => !actual.includes(name));
    const unexpected = actual.filter((name) => !expected.includes(name));
    throw new Error(`migration shard result census mismatch; missing=${missing.join(',')} unexpected=${unexpected.join(',')}`);
  }
  for (const xmlFile of xmlFiles) {
    const outerClass = basename(xmlFile).match(/^TEST-(.+?)(?:\$.*)?\.xml$/)[1];
    testsByClass.set(outerClass, (testsByClass.get(outerClass) ?? 0) + parseSuiteCounts(xmlFile, outerClass));
  }
  for (const className of expected) {
    if ((testsByClass.get(className) ?? 0) <= 0) {
      throw new Error(`migration shard class executed no tests (tests=0): ${className}`);
    }
  }
  return actual;
}

export function verifyMigrationShardArtifacts(artifactRoot, profile = loadMigrationDurationProfile(), classes = discoverMigrationTestClasses()) {
  const errors = validateMigrationDurationProfile(profile, classes);
  if (!existsSync(artifactRoot)) return [...errors, `migration shard artifact root is missing: ${artifactRoot}`];
  const plan = errors.length ? [] : buildMigrationShardPlan(profile, classes);
  const files = walkFiles(artifactRoot);
  const manifests = files.filter((file) => basename(file) === 'migration-shard-manifest.json');
  const executionData = files.filter((file) => file.endsWith('.exec'));
  if (manifests.length !== profile.shardCount) errors.push(`expected ${profile.shardCount} shard manifests, found ${manifests.length}`);
  if (executionData.length !== profile.shardCount) errors.push(`expected ${profile.shardCount} JaCoCo exec files, found ${executionData.length}`);
  executionData.filter((file) => statSync(file).size === 0).forEach((file) => errors.push(`empty JaCoCo exec file: ${file}`));
  const seen = new Set();
  const boundExecutionData = new Set();
  for (const file of manifests) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(file, 'utf8')); } catch { errors.push(`invalid shard manifest JSON: ${file}`); continue; }
    if (manifest.schemaVersion !== 1) errors.push(`invalid migration shard manifest schema: ${file}`);
    if (seen.has(manifest.shard)) errors.push(`duplicate migration shard manifest: ${manifest.shard}`);
    seen.add(manifest.shard);
    const expected = plan.find((candidate) => candidate.shard === manifest.shard);
    if (!expected) errors.push(`unknown migration shard manifest: ${manifest.shard}`);
    else if (JSON.stringify(manifest.classes) !== JSON.stringify(expected.classes)) errors.push(`migration shard class drift: ${manifest.shard}`);
    if (manifest.profileCommit !== profile.source.commit) errors.push(`migration shard profile commit drift: ${manifest.shard}`);
    const buildRoot = dirname(file);
    const executionFile = join(buildRoot, 'jacoco', 'test.exec');
    boundExecutionData.add(executionFile);
    if (!existsSync(executionFile) || statSync(executionFile).size === 0) {
      errors.push(`migration shard manifest has no nonempty bound JaCoCo exec: ${manifest.shard}`);
    }
    if (expected) {
      try {
        verifyMigrationShardResults(expected.classes, join(buildRoot, 'test-results', 'test'));
      } catch (error) {
        errors.push(`${manifest.shard} ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  for (const expected of plan) if (!seen.has(expected.shard)) errors.push(`missing migration shard manifest: ${expected.shard}`);
  for (const file of executionData) {
    if (!boundExecutionData.has(file)) errors.push(`unbound migration shard JaCoCo exec: ${file}`);
  }
  return errors;
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  try {
    const artifactRoot = argument('--verify-artifacts');
    if (artifactRoot) {
      const errors = verifyMigrationShardArtifacts(resolve(repoRoot, artifactRoot));
      if (errors.length) throw new Error(errors.join('\n'));
      console.log('Migration shard artifacts exactly cover the measured test population.');
      process.exit(0);
    }
    const shard = argument('--shard');
    const profile = loadMigrationDurationProfile();
    const plan = buildMigrationShardPlan(profile);
    const selected = plan[parseShard(shard, profile.shardCount)];
    console.log(`[migration-shard ${selected.shard}] ${selected.classes.length} classes, measured ${(selected.durationMs / 1000).toFixed(3)}s`);
    const executable = process.platform === 'win32' ? join(repoRoot, 'gradlew.bat') : join(repoRoot, 'gradlew');
    const result = spawnSync(executable, migrationShardGradleArguments(shard, profile), {
      cwd: repoRoot,
      env: { ...process.env, TZ: 'Asia/Seoul' },
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (result.error) throw result.error;
    if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
    const resultRoot = join(repoRoot, 'migration-tool', 'build', 'test-results', 'test');
    verifyMigrationShardResults(selected.classes, resultRoot);
    writeFileSync(join(repoRoot, 'migration-tool', 'build', 'migration-shard-manifest.json'), `${JSON.stringify({
      schemaVersion: 1,
      shard: selected.shard,
      profileCommit: profile.source.commit,
      classes: selected.classes,
    }, null, 2)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
