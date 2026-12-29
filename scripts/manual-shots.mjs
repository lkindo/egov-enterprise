#!/usr/bin/env node
/**
 * 격리 환경에서 찍은 화면 사진을 매뉴얼 원고 옆(`docs/01-product/user-manual/<moduleId>/shots/`)에 싣는 도구(제품 도구).
 *
 * 서비스의 매뉴얼 화면이 이 사진을 보인다. 원고가 부르는 사진만 싣고, 부르지 않게 된 사진은 지운다. 저장소와 배포물이
 * 커지지 않도록 256색 PNG 로 줄이며, 줄인 결과가 이미 실린 것과 같으면 다시 쓰지 않는다.
 *
 * 사용(먼저 `node scripts/manual-capture.mjs` 로 찍는다):
 *   node scripts/manual-shots.mjs [--shots build/manual/captures]
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractShotPlaceholders, parseManualFrontmatter } from './manual-build.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANUAL_DIR = 'docs/01-product/user-manual';

function listIfPresent(directory) {
  try {
    return readdirSync(directory);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function readIfPresent(file) {
  try {
    return readFileSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Next.js 가 함께 설치하는 sharp 로 색을 줄인다. */
function paletteEncoder(root) {
  const next = createRequire(path.join(root, 'frontend/package.json')).resolve('next/package.json');
  const sharp = createRequire(next)('sharp');
  return (bytes) => sharp(bytes).png({ palette: true, colours: 256, compressionLevel: 9, effort: 10 }).toBuffer();
}

/** 한 기능의 원고가 부르는 사진과 그 원고의 대상(user·admin). 잘못 적은 지시자는 부르지 않는 사진으로 보지 않고 멈춘다. */
function wantedShots(moduleDir) {
  return listIfPresent(moduleDir).filter((file) => file.endsWith('.md')).flatMap((file) => {
    const { meta, body } = parseManualFrontmatter(readFileSync(path.join(moduleDir, file), 'utf8'), file);
    return extractShotPlaceholders(body).shotIds.map((id) => ({ id, audience: meta.audience }));
  });
}

export async function publishShots({ root = DEFAULT_ROOT, shotsDir = path.join(root, 'build/manual/captures'), encode = paletteEncoder(root) } = {}) {
  const manualRoot = path.join(root, MANUAL_DIR);
  const problems = [];
  const pictures = [];
  const removed = [];
  for (const { name } of readdirSync(manualRoot, { withFileTypes: true }).filter((item) => item.isDirectory())) {
    const target = path.join(manualRoot, name, 'shots');
    const wanted = wantedShots(path.join(manualRoot, name));
    const taken = JSON.parse(readIfPresent(path.join(shotsDir, name, 'manifest.json')) ?? '{"shots":[]}').shots;
    for (const { id, audience } of wanted) {
      const file = path.join(target, `${id}.png`);
      const shot = taken.find((item) => item.id === id);
      const current = readIfPresent(file);
      if (!shot && !current) problems.push(`찍지 않은 사진 ${name}/${id}`);
      // 일반 사용자용 원고에 실은 사진은 관리자 화면이라도 모두가 본다.
      if ((shot && shot.audience !== audience) || wanted.some((other) => other.id === id && other.audience !== audience)) {
        problems.push(`대상이 다른 사진 ${name}/${id}(${audience} 원고)`);
      }
      if (shot) pictures.push({ file, current, label: `${name}/shots/${id}.png`, source: path.join(shotsDir, name, `${id}.png`) });
    }
    removed.push(...listIfPresent(target).filter((item) => item.endsWith('.png') && !wanted.some(({ id }) => item === `${id}.png`))
      .map((item) => ({ file: path.join(target, item), label: `${name}/shots/${item}` })));
  }
  if (problems.length > 0) throw new Error(`원고와 사진이 맞지 않습니다: ${problems.join(', ')}`);

  // 읽거나 줄이지 못하는 사진이 있으면 하나도 바꾸지 않도록 모두 준비한 뒤에 쓴다.
  for (const picture of pictures) picture.encoded = await encode(readFileSync(picture.source));
  const changed = pictures.filter(({ current, encoded }) => !current?.equals(encoded));
  for (const { file, encoded } of changed) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, encoded);
  }
  for (const { file } of removed) rmSync(file);
  const labels = (items) => items.map(({ label }) => label);
  return { written: labels(changed), unchanged: labels(pictures.filter((picture) => !changed.includes(picture))), removed: labels(removed) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--shots');
  if (args.length !== (at < 0 ? 0 : 2) || (at >= 0 && !args[at + 1])) {
    console.error('사용: node scripts/manual-shots.mjs [--shots <찍은 사진 폴더>]');
    process.exit(1);
  }
  publishShots(at < 0 ? {} : { shotsDir: path.resolve(args[at + 1]) }).then(
    ({ written, unchanged, removed }) => console.log(`[manual-shots] 새로 싣거나 바꿈 ${written.length}장 · 그대로 ${unchanged.length}장 · 지움 ${removed.length}장`),
    (error) => { console.error(`[manual-shots] 실패: ${error.message}`); process.exitCode = 1; },
  );
}
