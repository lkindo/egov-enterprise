#!/usr/bin/env node
/**
 * 수동 도메인 삭제(scripts/delete-domain.ps1)의 동반 삭제 판정.
 *
 * 생성기와 같은 requires 간선을 거꾸로 따라간다. 지우는 기능을 요구하는 기능은 함께 지운다 —
 * 남기면 컴파일되지 않거나, 주입받을 구현이 사라져 기동하지 않거나, 함께 생성하라는 묶음 선언을 어긴다.
 * 지우는 기능이 요구하는 기능은 남긴다. 그쪽은 지운 기능 없이도 선다.
 *
 * 화면을 같이 쓰는 데서 나온 간선(customOnly — 공동 화면·화면 참조)은 보지 않는다. 그 간선은 직접 선택 생성에서
 * 어떤 화면을 남길지 정하는 데만 쓴다. delete-domain 은 화면을 지우는 기능의 화면 소유(기능 파일의 owns.frontend·frontendAny)로
 * 지운다(planDomainFrontendPaths, 11단계 C5 — 종전에는 pack 단위로만 지웠다).
 *
 * 간선은 카탈로그 전체(loadProjectComposerCatalog)를 적재하지 않고 지금 트리에서 계산한다(treeDeletionCatalog).
 * 카탈로그는 원본 저장소의 기능(config/modules 의 기능 파일)이 모두 있고 화면 근거 파일·소유 표가 맞을 때만 적재된다. delete-domain 은
 * 생성물, 이미 한 번 지운 트리, 새 도메인을 스캐폴드한 트리에서도 돌아야 한다. 간선 규칙(Java 참조·지원 파일·묶음
 * 선언)은 카탈로그와 같은 함수를 쓰고, 원본 트리에서 두 결과가 같다는 것을 계약이 고정한다. 기능·지원 파일·묶음 선언·사용자
 * 문장은 매니페스트 v2 기능 파일(config/modules)에서 읽는다(11단계 C2). 스키마·파일 사이 대조는 카탈로그 적재가 한다.
 *
 * 종전 delete-domain 은 manifest clusters 를 방향 없이 고정점으로 넓혔다. 코드 참조·지원 파일 간선을 보지 않아
 * 템플릿만 지우면 커뮤니티가 쓰는 템플릿 배정 구현이 함께 지워졌고, 묶음에서 근거 없는 간선을 걷으면
 * 게시판·결재를 지울 때 그 기능을 요구하는 스크랩·행사가 남았다.
 *
 * 업무 앱 디렉터리 밖에서 함께 지울 Java 파일(api-server 컨트롤러·시험, 지원 파일)은 생성기 Java 투영으로 고른다(planDomainJavaFiles).
 *
 * 사용: node scripts/domain-deletion-plan.mjs --json [--root <저장소>] <도메인> [<도메인>...]
 * 출력 JSON 의 비 ASCII 문자는 \uXXXX 로 적는다. 콘솔 코드 페이지와 관계없이 PowerShell 이 같은 값을 읽는다.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_SOURCE_ROOT, apiSourceRequirements, appSourceDomain, javaDomainReferences } from './project-composer-catalog.mjs';
import { CORE_FILE, MODULES_DIRECTORY, MODULES_SCHEMA, PRESETS_FILE } from './composer-modules.mjs';
import { supportFileDirectoryDomain, supportFileOwners } from './project-composer-source.mjs';
import { planJavaRemoval } from './reusable-java-removal-plan.mjs';

const APP_ROOT = 'business-app/src/main/java/nuri/business';

/**
 * @param {{ catalog: { capabilities: { id: string, present?: boolean, requires: { domain: string, kind: string, customOnly?: boolean, userReason?: string | null }[] }[] }, requested: string[] }} input
 * @returns {{ requested: string[], domains: string[], added: { domain: string, because: { from: string, to: string, kinds: string[], userReason: string | null } }[] }}
 */
export function planDomainDeletion({ catalog, requested }) {
  const capabilities = [...catalog.capabilities].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const known = new Set(capabilities.map(capability => capability.id));
  const names = [...new Set((requested ?? []).map(name => String(name).trim().toLowerCase()).filter(Boolean))].sort();
  if (!names.length) throw new Error('no domain to delete');
  const unknown = names.filter(name => !known.has(name));
  if (unknown.length) throw new Error(`unknown domain: ${unknown.join(', ')} (known: ${[...known].join(', ')})`);

  const deleting = new Set(names);
  const added = [];
  const queue = [...names];
  while (queue.length) {
    const removed = queue.shift();
    for (const capability of capabilities) {
      // 소스가 이미 없는 기능은 동반 삭제로 더하지 않는다. 지울 것이 없고, 그 기능을 거쳐 다른 기능을 끌어오지도 않는다.
      if (deleting.has(capability.id) || capability.present === false) continue;
      const edges = capability.requires.filter(edge => edge.domain === removed && !edge.customOnly);
      if (!edges.length) continue;
      deleting.add(capability.id);
      queue.push(capability.id);
      added.push({ domain: capability.id, because: { from: capability.id, to: removed,
        kinds: [...new Set(edges.map(edge => edge.kind))].sort(), userReason: edges.find(edge => edge.userReason)?.userReason ?? null } });
    }
  }
  return { requested: names, domains: [...deleting].sort(), added };
}

function javaFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.java'))
    .map(entry => join(entry.parentPath ?? entry.path, entry.name)).sort();
}

/**
 * 지금 트리의 기능 파일(config/modules/<기능 id>.json). 필수 기반·시작 구성·스키마 파일은 기능이 아니다.
 * 생성기는 config/modules 를 구성의 기능 파일만 남기도록 투영한다(11단계 C3) — 생성물에서도 기능 파일이 그 생성물의 기능 집합이다.
 */
function treeModules(root) {
  const directory = join(root, MODULES_DIRECTORY);
  return readdirSync(directory).filter(name => name.endsWith('.json') && ![MODULES_SCHEMA, CORE_FILE, PRESETS_FILE].includes(name)).sort()
    .map(name => JSON.parse(readFileSync(join(directory, name), 'utf8')));
}

/**
 * 지금 트리에서 삭제 판정에 쓰는 기능 목록을 만든다. 기능은 기능 파일(매니페스트 v2)이고, 간선은
 * 카탈로그의 비 customOnly 간선과 같은 네 종류다 — 업무 앱 Java 참조(java), api-server 디렉터리 소유 기능의 Java 참조(java,
 * 컨트롤러가 다른 기능 타입을 참조하는 결합), 다른 기능 디렉터리의 지원 파일(java), 생성 묶음 선언(manifest).
 * 기능 파일이 없는 기능 디렉터리(스캐폴드한 새 도메인)의 소스는 건너뛴다 — 그 소스의 잔존 참조는 delete-domain 의 잔존 참조 검사가 알린다.
 * 업무 앱 디렉터리가 하나도 남지 않은 기능은 present: false 다.
 */
export function treeDeletionCatalog(root) {
  root = resolve(root);
  const modules = treeModules(root);
  const domains = modules.map(module => module.id).sort();
  const known = new Set(domains);
  const requires = new Map(domains.map(domain => [domain, new Map()]));
  const add = (from, to, kind) => { if (to !== from && known.has(to)) requires.get(from).set(`${to}\u0000${kind}`, { domain: to, kind }); };
  for (const absolute of javaFiles(join(root, APP_ROOT))) {
    const domain = appSourceDomain(relative(root, absolute).split(sep).join('/'));
    if (!known.has(domain)) continue;
    for (const referenced of javaDomainReferences(readFileSync(absolute, 'utf8'))) add(domain, referenced, 'java');
  }
  for (const absolute of javaFiles(join(root, API_SOURCE_ROOT))) {
    const { owner, requires: required } = apiSourceRequirements(relative(root, absolute).split(sep).join('/'), readFileSync(absolute, 'utf8'), known);
    for (const domain of required) add(owner, domain, 'java');
  }
  const userReasons = new Map();
  for (const module of modules) {
    for (const file of module.backend?.supportFiles ?? []) {
      const directoryDomain = typeof file === 'string' ? supportFileDirectoryDomain(file) : null;
      if (directoryDomain) add(module.id, directoryDomain, 'java');
    }
    for (const edge of module.dependsOn ?? []) if (edge.kind === 'bundle') add(module.id, edge.to, 'manifest');
    for (const row of module.requires ?? []) userReasons.set(`${module.id}>${row.to}`, row.userReason);
  }
  return { capabilities: domains.map(id => ({ id,
    present: ['domain', 'service'].some(layer => existsSync(join(root, APP_ROOT, layer, id))),
    requires: [...requires.get(id).values()].sort((left, right) => (`${left.domain}\u0000${left.kind}` < `${right.domain}\u0000${right.kind}` ? -1 : 1))
      .map(edge => ({ ...edge, userReason: userReasons.get(`${id}>${edge.domain}`) ?? null })) })) };
}

const JAVA_MODULES = ['foundation', 'business-core', 'business-app', 'api-server'];

/**
 * 지우는 기능의 업무 앱 디렉터리 밖에서 함께 지울 Java 파일과 그 사유. 판정은 생성기 Java 투영(planJavaRemoval)을 그대로 쓴다 —
 * 지우는 기능의 지원 파일, 그리고 지우는 타입을 참조해 남기면 컴파일되지 않는 파일(api-server 컨트롤러·시험, 게이트 포함)이다.
 * 컨트롤러는 기능 이름과 다른 패키지에 있을 수 있다(행사·외부인사·포상 컨트롤러는 controller/business/operation). 디렉터리 이름으로
 * 찾으면 그런 컨트롤러가 남아 컴파일이 깨진다.
 * 수동 삭제는 소스를 고쳐 쓰지 않으므로 생성기의 소스 투영 없이 원문으로 판정한다. 이미 지운 트리에서는 지원 파일이 없을 수 있어,
 * 남아 있는 지원 파일만 판정에 넣는다. 기능 소유(기능 목록·지원 파일)는 기능 파일(매니페스트 v2)에서 읽는다(11단계 C3).
 * @returns {{ file: string, reason: string }[]}
 */
export function planDomainJavaFiles(root, domains) {
  root = resolve(root);
  const deleting = new Set(domains);
  const modules = treeModules(root);
  const ids = modules.map(module => module.id);
  const supportFiles = supportFileOwners(root, modules.map(module => ({ owner: module.id, owned: [module.id], domain: module.id,
    files: (module.backend?.supportFiles ?? []).filter(file => typeof file === 'string' && existsSync(join(root, file))) }))
    .filter(entry => entry.files.length), ids);
  const plan = planJavaRemoval(root, { domains: ids, supportFiles }, { resolvedDomains: ids.filter(domain => !deleting.has(domain)) },
    JAVA_MODULES.flatMap(module => javaFiles(join(root, module, 'src'))), { projectSource: (_file, source) => source });
  const inside = plan.directDirectories.map(directory => `${directory}${sep}`);
  return [...plan.removed].filter(path => !inside.some(prefix => path.startsWith(prefix)))
    .map(path => ({ file: relative(root, path).split(sep).join('/'), reason: plan.removalReason.get(path) ?? '' }))
    .sort((left, right) => (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
}

/**
 * 지우는 기능이 소유한 화면 경로(저장소 기준, frontend/…). 기능 파일의 owns.frontend 는 그 기능만 지우면 빠지고, 함께 소유한 화면
 * (owns.frontendAny — 그 기능이나 with 기능 가운데 하나라도 있으면 남는다)은 소유한 기능을 모두 지울 때만 빠진다. 생성기 투영의 화면 제외
 * 규칙(project-composer-recipe 의 includeRule)과 같다. 종전 delete-domain 은 pack 의 removePaths 를 pack 전체를 지울 때만 지웠다(11단계 C5).
 * @returns {string[]}
 */
export function planDomainFrontendPaths(root, domains) {
  const deleting = new Set(domains);
  const paths = new Set();
  for (const module of treeModules(resolve(root))) {
    if (deleting.has(module.id)) for (const path of module.owns?.frontend ?? []) paths.add(`frontend/${path}`);
    for (const rule of module.owns?.frontendAny ?? []) {
      if ([module.id, ...(rule.with ?? [])].every(domain => deleting.has(domain))) paths.add(`frontend/${rule.path}`);
    }
  }
  return [...paths].sort();
}

/** JSON 을 ASCII 만으로 적는다. */
export function asciiJson(value) {
  // u 플래그를 두지 않는다. BMP 밖 문자는 서로게이트 반쪽마다 따로 적혀야 올바른 JSON 이다.
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const args = process.argv.slice(2);
  const mode = args.shift();
  let root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  if (args[0] === '--root') { args.shift(); root = resolve(args.shift() ?? ''); }
  if (mode !== '--json' || !args.length) {
    console.error('사용법: node scripts/domain-deletion-plan.mjs --json [--root <저장소>] <도메인> [<도메인>...]');
    process.exit(2);
  }
  try {
    const plan = planDomainDeletion({ catalog: treeDeletionCatalog(root), requested: args });
    process.stdout.write(`${asciiJson({ ...plan, javaFiles: planDomainJavaFiles(root, plan.domains),
      frontendPaths: planDomainFrontendPaths(root, plan.domains) })}\n`);
  } catch (error) {
    console.error(`[domain-deletion-plan] ${error.message}`);
    process.exit(1);
  }
}
