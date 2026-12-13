#!/usr/bin/env node
/**
 * 에이전트가 셸 명령을 실행하기 전에 거치는 공용 가드 — Claude Code·Codex·Antigravity 가 같은 규칙을 쓴다.
 *
 * 규칙은 아래 RULES 하나다. 각 규칙은 이 저장소에서 실제로 반복된 실수에서 왔고(why), 대신 쓸 방법을 알려 준다(fix) —
 * 에이전트 한쪽의 기억에 글로만 남아 있던 함정을 어느 에이전트가 작업해도 걸리는 장치로 옮긴 것이다(pstack /correct 방식).
 * 도구별 연결은 얇은 어댑터 셋이다: `.claude/settings.json`(PreToolUse), `.codex/hooks.json`(PreToolUse),
 * `.agents/hooks.json`(Antigravity PreToolUse). 판정은 모두 이 파일이 한다.
 *
 * 병합 권위는 required CI 이고, 이 가드는 그 앞에서 같은 실수를 일찍 막는 보조다. 그래서 입력을 읽지 못하거나 판정 중 오류가 나면
 * 막지 않는다(평소 권한 흐름 그대로 — Claude·Codex 는 빈 출력, Antigravity 는 Always Allow 캐시를 따르는 ask 출력). 막지 않은 명령에도 승인을 대신 내리지 않는다. 다만 "걸린 규칙 없음"과 구분되도록
 * 실패한 규칙 id(또는 단계 이름)와 오류 이름만 stderr 에 한 줄 남긴다 — 명령 원문·인자·오류 메시지는 비밀이 섞일 수 있어 남기지 않는다.
 * 어댑터가 살아 있는지는 `echo AGENT_GUARD_CANARY` 가 막히는지로 본다(guard-canary 규칙).
 *
 *   deny — 막고 이유와 대신 쓸 방법을 에이전트에게 돌려준다.
 *   ask  — 사용자에게 묻는다(AGENTS.md 가 사전 승인을 요구하는 작업). Codex 는 묻는 판정이 없어 막고 "사용자 승인 후 직접 실행"을 안내한다.
 *
 * 사용: node scripts/agent-guard.mjs --agent claude|codex|antigravity   (stdin 으로 각 도구의 PreToolUse 입력 JSON)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENTS = new Set(['claude', 'codex', 'antigravity']);
const GIT_TIMEOUT_MS = 3000;

/** 한 줄에서 heredoc 시작(`<<EOF`·`<<-'EOF'`)의 구분자. 같은 줄에서 닫히는 문자열 안의 `<<`(예: `-m "Fix << EOF"`)는 세지 않는다. */
function heredocDelimiter(line) {
  const literals = [];
  for (const match of line.matchAll(/'[^']*'|"(?:\\.|[^"\\])*"/g)) {
    // `<<'EOF'` 의 따옴표는 구분자 표기라 문자열 리터럴이 아니다.
    if (/<<-?\s*$/.test(line.slice(0, match.index))) continue;
    literals.push([match.index, match.index + match[0].length]);
  }
  for (const match of line.matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g)) {
    if (line[match.index - 1] === '<') continue; // `<<<` here-string
    if (literals.some(([start, end]) => match.index > start && match.index < end)) continue;
    return match[2];
  }
  return null;
}

/**
 * heredoc·PowerShell here-string 의 본문을 지운다 — 커밋 메시지 속 문구가 규칙에 걸리지 않게 한다.
 * here-string 끝줄의 뒤쪽(`'@ | git commit -F -`)은 명령이라 남긴다.
 */
export function withoutHeredocBodies(command) {
  const lines = command.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let terminator = null;
  for (const line of lines) {
    if (terminator) {
      const end = terminator.exec(line);
      out.push(end ? (end[1] ?? '') : '');
      if (end) terminator = null;
      continue;
    }
    const delimiter = heredocDelimiter(line);
    if (delimiter) { out.push(line); terminator = new RegExp(`^\\s*${delimiter}\\s*$`); continue; }
    const hereString = /@(['"])\s*$/.exec(line);
    // 여는 표시(`@'`)도 공백으로 바꾼다 — 남기면 따옴표 가리기가 그 `'` 를 문자열 시작으로 읽어 뒤를 모두 가린다.
    // here-string 규칙은 원문 전체(command)에서 여는 표시를 따로 본다.
    out.push(hereString ? line.slice(0, hereString.index) + ' '.repeat(line.length - hereString.index) : line);
    if (hereString) terminator = new RegExp(`^${hereString[1]}@(.*)$`);
  }
  return out.join('\n');
}

/**
 * 따옴표 안의 내용은 같은 길이의 밑줄로, 셸 주석(`#` 뒤)은 공백으로 가린다 — 메시지·주석 속 문구를 명령으로 읽지 않는다.
 * 문자를 하나씩 읽어 주석 속 아포스트로피(`# Let's …`)가 다음 줄 명령까지 문자열로 삼키지 않게 한다.
 * 큰따옴표 안의 `\"`·PowerShell 의 `` `" `` 는 문자열을 닫지 않는다.
 */
export function maskQuoted(text) {
  let out = '';
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (quote === '"' && (char === '\\' || char === '`') && index + 1 < text.length) { out += '__'; index += 1; continue; }
      if (char === quote) { out += char; quote = null; continue; }
      out += '_';
      continue;
    }
    if (char === '#' && (index === 0 || /\s/.test(text[index - 1]))) {
      const end = text.indexOf('\n', index);
      const stop = end < 0 ? text.length : end;
      out += ' '.repeat(stop - index);
      index = stop - 1;
      continue;
    }
    if (char === '\'' || char === '"') quote = char;
    out += char;
  }
  return out;
}

/**
 * 줄 이음(bash 의 `\`+줄바꿈, PowerShell 의 `` ` ``+줄바꿈)을 같은 길이의 공백으로 바꾼다 — 여러 줄로 쓴 한 명령을 한 조각으로 읽는다.
 * 길이를 보존해 원문과 가린 판의 위치가 그대로 맞는다. heredoc 본문을 지운 뒤에 쓴다(본문 끝의 `\` 가 끝줄을 삼키지 않게).
 */
export function joinContinuations(text) {
  return text.replace(/[\\`]\r?\n/g, (match) => ' '.repeat(match.length));
}

/** 셸 구분자(&&·||·;·|·줄바꿈)로 나눈 명령 조각. 원문(heredoc 본문 제외)과 따옴표를 가린 판을 짝으로 돌려준다. */
export function segments(command) {
  return splitSegments(withoutHeredocBodies(command));
}

/**
 * heredoc 본문을 이미 지운 원문을 조각으로 나눈다. withoutHeredocBodies 는 두 번 적용하면 안 된다(끝줄을 지운 뒤라 뒤를 모두 본문으로 읽는다).
 * 각 조각은 원문 안의 위치(start·end)도 갖는다 — 명령 치환이 어느 조각 뒤에서 실행되는지 가른다.
 */
function splitSegments(raw) {
  const masked = maskQuoted(raw);
  const parts = [];
  let start = 0;
  const separator = /&&|\|\||[;|\n]/g;
  for (let match; (match = separator.exec(masked));) {
    parts.push({ raw: raw.slice(start, match.index), code: masked.slice(start, match.index), start, end: match.index });
    start = match.index + match[0].length;
  }
  parts.push({ raw: raw.slice(start), code: masked.slice(start), start, end: raw.length });
  return parts.filter((part) => part.code.trim());
}

const tokens = (text) => text.trim().split(/\s+/).filter(Boolean);
const unquote = (value) => value.replace(/^(['"])(.*)\1$/s, '$2');

/** `git worktree add` 에서 값을 다음 단어로 받는 옵션 — 그 값(브랜치 이름·잠금 사유)을 경로로 읽지 않는다. */
const WORKTREE_ADD_VALUE_OPTIONS = new Set(['-b', '-B', '--reason']);

/**
 * `git worktree add` 의 인자 단어들(`add` 뒤). worktree add 가 아니면 null 이다. 단어는 따옴표 경계를 지켜 나누고(`"D:\a b"` 는 한 단어),
 * git 전역 옵션(`-C <dir>`·`"-C"` 처럼 따옴표 친 것 포함)은 셸이 넘길 값으로 가려 건너 실제 하위 명령 자리에서 읽는다.
 */
/** git 실행 파일 이름인가(`git`·`git.exe`·경로). */
const isGitExecutable = (value) => /(^|[\\/])git(\.exe)?$/i.test(value ?? '');

/**
 * 셸 없는 argv(문자열로 바꾸지 않은 칸 배열)가 `git [전역 옵션…] worktree add …` 인가. 칸 경계가 그대로라 셸 해석 문제가 없다 — Codex 가 셸 없이
 * 넘긴 argv 는 문자열로 이어 판정하면 공백·따옴표·`;` 든 칸이 하위 명령을 가린다(Codex 56·58·59차).
 */
export function argvWorktreeAdd(argv) {
  return argvWorktreeAddAt(argv) >= 0;
}

/** argv 가 `git [전역 옵션…] worktree add` 면 `add` 다음 칸의 위치, 아니면 -1. */
function argvWorktreeAddAt(argv) {
  if (!Array.isArray(argv) || !isGitExecutable(argv[0])) return -1;
  let index = 1;
  while (index < argv.length && String(argv[index]).startsWith('-')) index += GIT_VALUE_OPTIONS.has(argv[index]) ? 2 : 1;
  return argv[index] === 'worktree' && argv[index + 1] === 'add' ? index + 2 : -1;
}

/** 셸 없는 argv 의 `git worktree add` 경로 칸(옵션·그 값을 건너뛴 첫 피연산자). 없으면 null. */
function argvWorktreeAddPath(argv) {
  const start = argvWorktreeAddAt(argv);
  if (start < 0) return null;
  for (let index = start; index < argv.length; index += 1) {
    const value = String(argv[index]);
    if (WORKTREE_ADD_VALUE_OPTIONS.has(value)) { index += 1; continue; }
    if (!value.startsWith('-')) return value;
  }
  return null;
}

/** 작업 트리 경로의 디렉터리 이름이 E2E 매처와 겹치는가(quality·journeys·contracts 로 끝난다). */
const collidesWithE2e = (path) => path !== null && path.split(/[\\/]/).some((part) => /(quality|journeys|contracts)$/i.test(part));

/**
 * `git worktree add` 의 인자 단어들(`add` 뒤). worktree add 가 아니면 null 이다. 단어는 따옴표 경계를 지켜 나누고(`"D:\a b"` 는 한 단어),
 * 실행 파일은 호출 연산자(`&"…\git.exe"`)를 벗긴 값으로, git 전역 옵션(`-C <dir>`·`"-C"` 포함)은 셸이 넘길 값으로 가려 건너 실제 하위 명령
 * 자리에서 읽는다.
 */
function worktreeAddArgs(rawCode, raw, view = null, start = 0) {
  // 단어 경계는 셸 규칙에 맞게 가린 판으로 잡는다(PowerShell 의 `"D:\x\"`, 최종 검토).
  const { code } = quoteAwareMask(rawCode, raw, view, start);
  // PowerShell 의 출력 대입(`$result = git …`·`$null=git …`·`$x =git …`)은 우변이 명령이다 — 공백 유무와 상관없다(Codex 60·61차).
  const all = alignedWords(code, raw);
  const first = commandAt(all.map((word) => word.code));
  const target = all[first]?.code ?? '';
  const joined = /^\$[\w:]+=/u.exec(target);
  const spaced = /^\$[\w:]+$/u.test(target) && all[first + 1]?.code.startsWith('=') ? all[first + 1] : null;
  if (joined || spaced) {
    const word = joined ? all[first] : spaced;
    const cut = word.end - word.code.length + (joined ? joined[0].length : 1);
    return worktreeAddArgs(code.slice(cut), raw.slice(cut));
  }
  const invoked = invokedCommand(code, raw);
  if (!invoked || !isGitExecutable(invoked.name)) return null;
  const words = invoked.args;
  let index = 0;
  while (index < words.length && shellWordValue(words[index].text).startsWith('-')) {
    index += GIT_VALUE_OPTIONS.has(shellWordValue(words[index].text)) ? 2 : 1;
  }
  if (shellWordValue(words[index]?.text ?? '') !== 'worktree' || shellWordValue(words[index + 1]?.text ?? '') !== 'add') return null;
  return words.slice(index + 2);
}

/** 따옴표 밖의 `worktree add` 낱말 — 앞뒤가 이름 글자가 아니면 된다(`{ git worktree add …`·`$x=git worktree add …`). */
const WORKTREE_ADD_TEXT = /(?:^|[^\w-])worktree\s+add(?:[^\w-]|$)/u;

/**
 * git 이 쓰인 조각에서 따옴표 밖에 `worktree add` 가 보이면 그렇다고 본다. 명령 구조를 하나씩 풀지 않는다 — 블록·대입·호출 연산자·셸마다 다른
 * 이스케이프를 구조로 쫓으면 꼴마다 빈틈이 났다(Codex 56~61차). 따옴표 안(메시지·검색어)은 가린 판에 없고, 따옴표가 닫히지 않았으면
 * (PowerShell 의 `"D:\x\"` 를 bash 규칙으로 읽은 경우) 경계를 알 수 없어 원문에서 찾는다. 따옴표 없이 쓴 `echo worktree add` 같은 드문 꼴은
 * 묻게 되는 쪽을 받아들인다.
 */
function textualWorktreeAdd(code, raw, view = null, start = 0) {
  if (!/(?:^|[^\w-])git(?:\.exe)?(?:[^\w-]|$)/iu.test(raw)) return false;
  const { code: masked, closed } = quoteAwareMask(code, raw, view, start);
  // 어느 셸 규칙으로도 따옴표가 닫히지 않으면 경계를 알 수 없어 원문을 본다.
  return WORKTREE_ADD_TEXT.test(closed ? masked : raw);
}

const hasUnclosedQuote = (masked) => ['"', "'"].some((quote) => (masked.split(quote).length - 1) % 2 === 1);

/**
 * 따옴표를 가린 판. bash 규칙으로 닫히지 않는데 PowerShell 규칙(백슬래시는 글자, 백틱·겹친 따옴표가 이스케이프)으로는 닫히면 PowerShell 판을
 * 쓴다 — `git -C "D:\x\" commit -m "… worktree add …"` 를 bash 규칙으로 가리면 메시지가 따옴표 밖으로 나와 하위 명령처럼 읽힌다(최종 검토).
 * 길이를 보존하므로 원문과 위치가 그대로 맞는다. 조각 나누기는 bash 규칙으로 하므로 메시지 안의 `;` 에서 조각이 잘릴 수 있다 — 명령 전체(view)
 * 를 PowerShell 규칙으로 가려 이 조각 자리(start)를 잘라 쓰고, 그것도 닫히지 않으면 이 조각만 다시 가린다(최종 재검토).
 */
function quoteAwareMask(code, raw, view = null, start = 0) {
  // PowerShell 판을 쓸지는 명령 전체로 정한다 — 메시지 안의 `;` 두 개 사이 조각에는 따옴표가 없어 조각만 보면 보정이 필요한지 모른다.
  // 닫힘 여부도 전체 판으로 정한다 — 전체에서 닫힌 따옴표도 조각으로 자르면 조각 안의 따옴표 수는 홀수일 수 있다(최종 재검토·확인).
  if (typeof view === 'string' && hasUnclosedQuote(maskQuoted(view))) {
    const whole = maskQuotedPowerShell(view);
    if (!hasUnclosedQuote(whole)) return { code: whole.slice(start, start + raw.length), closed: true };
  }
  if (!hasUnclosedQuote(code)) return { code, closed: true };
  const powershell = maskQuotedPowerShell(raw);
  return hasUnclosedQuote(powershell) ? { code, closed: false } : { code: powershell, closed: true };
}

/**
 * PowerShell 규칙으로 따옴표 안을 밑줄로, 따옴표 밖 주석(`#` 뒤 줄 끝까지)을 공백으로 가린다 — 큰따옴표 안의 이스케이프는 백틱과 겹친 따옴표
 * 뿐이고, 작은따옴표 안은 겹친 따옴표뿐이다. 길이를 보존한다.
 */
function maskQuotedPowerShell(text) {
  let out = '';
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if ((quote === '"' && char === '`' && index + 1 < text.length) || (char === quote && text[index + 1] === quote)) { out += '__'; index += 1; continue; }
      if (char === quote) { out += char; quote = null; continue; }
      out += '_';
      continue;
    }
    if (char === '#' && (index === 0 || /\s/.test(text[index - 1]))) {
      const end = text.indexOf('\n', index);
      const stop = end < 0 ? text.length : end;
      out += ' '.repeat(stop - index);
      index = stop - 1;
      continue;
    }
    if (char === '\'' || char === '"') quote = char;
    out += char;
  }
  return out;
}

/** 뒤 단어를 명령 자리에 두는 셸 예약어 — `for …; do git …`·`if …; then …; else …` 의 조각은 예약어 다음이 명령이다. */
const SHELL_KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until']);

/** 조각의 명령 단어 위치 — 앞의 환경 변수 대입(`K=V`), PowerShell 호출 연산자(`&`), 셸 예약어를 건너뛴다. */
function commandAt(words) {
  let index = 0;
  while (index < words.length && (/^[A-Za-z_]\w*=/.test(words[index]) || words[index] === '&' || SHELL_KEYWORDS.has(words[index]))) index += 1;
  return index;
}

/** Git Bash 의 `/d/…` 경로를 Windows 경로(`d:/…`)로 바꾼다. 다른 플랫폼은 그대로다. */
const fromMsysPath = (path) => (process.platform === 'win32' ? path.replace(/^\/([A-Za-z])(\/|$)/, '$1:/') : path);

/**
 * git 호출이면 하위 명령·인자와 `-C` 디렉터리. `git -C dir -c k=v commit …` 형태를 읽는다.
 * git 은 명령 자리에 있을 때만 센다 — `rg git commit docs` 의 git 은 검색어다.
 */
/** 값을 다음 단어로 받는 git 전역 옵션 — 그 값(`--git-dir <경로>` 의 경로)을 하위 명령으로 읽지 않는다. */
// `--exec-path` 는 값 없이 쓰면 경로를 출력하고 `--config-env` 는 `=` 형태만 받으므로 넣지 않는다.
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);

export function gitInvocation(code) {
  const words = tokens(code);
  const at = commandAt(words);
  if (!/(^|[\\/])git(\.exe)?$/i.test(words[at] ?? '')) return null;
  let index = at + 1;
  let dir = null;
  while (index < words.length && words[index].startsWith('-')) {
    if (words[index] === '-C') dir = words[index + 1] ?? null;
    index += GIT_VALUE_OPTIONS.has(words[index]) ? 2 : 1;
  }
  if (index >= words.length) return null;
  return { sub: words[index], args: words.slice(index + 1), dir };
}

const hasFlag = (args, ...flags) => args.some((arg) => flags.includes(arg) || flags.some((flag) => flag.startsWith('--') && arg.startsWith(`${flag}=`)));
const hasShortFlag = (args, letter) => args.some((arg) => /^-[A-Za-z]+$/.test(arg) && arg.includes(letter));

function onPath(executable) {
  const names = process.platform === 'win32' ? [`${executable}.exe`, `${executable}.cmd`, executable] : [executable];
  return (process.env.PATH ?? '').split(delimiter).some((dir) => dir && names.some((name) => existsSync(join(dir, name))));
}

function defaultGitRunner(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
}
let activeGitRunner = defaultGitRunner;

/** git 하위 프로세스를 실행하고 타임아웃·실행 실패(result.error)는 규칙 판정 실패 경로로 던진다. */
function spawnGit(args, cwd) {
  if (cwd && !existsSync(cwd)) return { status: 1, stdout: '', stderr: '' };
  const result = activeGitRunner(args, cwd);
  if (result.error) {
    const err = new Error('git invocation failed');
    err.name = typeof result.error.code === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(result.error.code)
      ? result.error.code
      : errorName(result.error);
    throw err;
  }
  return result;
}

function repoTop(cwd) {
  const result = spawnGit(['rev-parse', '--show-toplevel'], cwd);
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * 지우려는 로컬 브랜치의 끝 커밋이 모두 원격 추적 ref 에 있는가 — 그러면 강제 삭제(-D)로 잃는 로컬 전용 커밋이 없다.
 * squash 병합 뒤에는 `git branch -d` 가 "not fully merged" 로 거부하므로, 병합한 브랜치의 로컬 정리는 이 판정으로 묻지 않고 통과한다.
 * 이름을 읽지 못하거나 git 이 실패하면 false(묻는다)다.
 */
function branchTipsPushed(args, cwd) {
  const names = args.filter((arg) => !arg.startsWith('-'));
  if (!names.length) return false;
  return names.every((name) => {
    const tip = spawnGit(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], cwd);
    if (tip.status !== 0) return false;
    const remotes = spawnGit(['for-each-ref', '--contains', tip.stdout.trim(), '--format=%(refname)', 'refs/remotes'], cwd);
    return remotes.status === 0 && remotes.stdout.trim().length > 0;
  });
}

/**
 * 이 조각이 훅을 끄는 환경 변수(SKIP_HOOKS·SKIP_HARNESS — .githooks 는 값이 비어 있지 않으면 건너뛴다)를 비어 있지 않은 값으로 정하는가.
 * 명령 자리의 대입만 본다: 명령 앞 `K=V`, `export`·`set`·`env` 뒤의 `K=V`, PowerShell `$env:K = V`. 검색어·인자 속 문구는 세지 않는다.
 */
function setsHookSkipVariable(raw) {
  const words = tokens(raw);
  const skip = /^(SKIP_HOOKS|SKIP_HARNESS)$/i;
  const empty = (value) => value === undefined || ['', '""', "''"].includes(value);
  const ps = /^\$env:([A-Za-z_]\w*)\s*=\s*(.*)$/i.exec(raw.trim());
  if (ps) return skip.test(ps[1]) && !empty(ps[2].trim());
  // `export`·`set`·`env` 와, SOP §6.2 가 가르치는 셸 공용 형태 `npx cross-env K=V …` 의 앞 단어를 건너뛴다.
  let index = 0;
  while (index < words.length && ['export', 'set', 'env', 'npx', 'cross-env', 'cross-env-shell'].includes(words[index].toLowerCase())) index += 1;
  // CMD 의 `set "K=V"` 처럼 따옴표 친 대입도 같은 대입이다.
  for (; index < words.length && /^[A-Za-z_]\w*=/.test(unquote(words[index])); index += 1) {
    const [name, ...rest] = unquote(words[index]).split('=');
    if (skip.test(name) && !empty(rest.join('='))) return true;
  }
  return false;
}

/**
 * 따옴표를 가린 판(code)의 단어 경계로 원문(raw)을 자른다. 가리기는 길이를 보존하므로 따옴표 속 공백이 단어를 나누지 않고,
 * 가린 주석은 단어가 되지 않는다. 각 단어는 판정용 가린 판(`code`)과 따옴표를 벗긴 원문 값(`value`)을 함께 갖는다.
 */
function alignedWords(code, raw) {
  return [...code.matchAll(/\S+/g)].map((match) => {
    const end = match.index + match[0].length;
    const text = raw.slice(match.index, end);
    return { code: match[0], text, value: unquote(text), end };
  });
}

/** 셸 단어 하나를 그 셸이 넘길 값으로 푼다 — 작은따옴표는 그대로, 큰따옴표는 `\"`·`` `" `` 같은 이스케이프를 푼다. */
function shellWordValue(text) {
  const single = /^'(.*)'$/s.exec(text);
  if (single) return single[1];
  const double = /^"(.*)"$/s.exec(text);
  return double ? double[1].replace(/\\(["\\$`])|`(["`$])/g, '$1$2') : text;
}

const SHELL_WRAPPER = /(?:^|[\\/])(bash|sh|zsh|dash|pwsh|powershell|cmd)(?:\.exe)?$/i;

/**
 * 명시적 셸 래퍼(`bash -c '…'`·`pwsh -Command "…"`·`cmd /c …`)가 실행할 스크립트. 래퍼가 아니거나 스크립트를 넘기지 않으면 null.
 * bash 계열은 `-c`(·`-lc` 같은 묶음) 다음 한 단어가 스크립트이고, PowerShell·cmd 는 `-Command`·`/c` 뒤 나머지 전체가 명령이다.
 * 일반 셸 파서가 아니다 — `xargs`·`env`·`sudo` 같은 접두 명령은 보지 않는다.
 */
export function wrappedScript(code, raw) {
  const words = alignedWords(code, raw);
  const at = commandAt(words.map((word) => word.code));
  const shell = SHELL_WRAPPER.exec(words[at]?.value ?? '')?.[1].toLowerCase();
  if (!shell) return null;
  const rest = (index) => {
    const tail = words.slice(index + 1);
    if (!tail.length) return null;
    return tail.length === 1 ? shellWordValue(tail[0].text) : raw.slice(words[index].end).trim();
  };
  for (let index = at + 1; index < words.length; index += 1) {
    const option = words[index].code;
    if (shell === 'cmd') {
      if (/^\/[ck]$/i.test(option)) return rest(index);
      continue;
    }
    if (shell === 'pwsh' || shell === 'powershell') {
      if (/^-(?:c|command)$/i.test(option)) return rest(index);
      continue;
    }
    if (/^[-+]o$/i.test(option)) { index += 1; continue; } // `-o pipefail` 의 값
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(option)) return words[index + 1] ? shellWordValue(words[index + 1].text) : null;
    if (!/^[-+]/.test(option)) return null; // 스크립트 파일을 실행한다
  }
  return null;
}

/**
 * 따옴표 밖의 이 `#` 이 셸 주석을 여는가 — 단어의 첫 글자일 때만이다(bash·PowerShell 공통). 앞이 공백·`;`·`&`·`|`·`(` 이거나 텍스트 처음이면
 * 주석이고, `a#b`·`$#`·`${#x}`·`)#` 처럼 단어 중간이면 아니다.
 */
const opensComment = (text, index) => text[index] === '#' && (index === 0 || /[\s;&|(]/.test(text[index - 1]));

/** 주석이 끝나는 위치(줄바꿈 바로 앞). 줄바꿈이 없으면 텍스트 끝이다. */
const commentEnd = (text, index) => {
  const end = text.indexOf('\n', index);
  return end < 0 ? text.length : end;
};

/** `$(` 바로 뒤(from)에서 시작해 짝이 맞는 `)` 의 위치. 따옴표·주석 안의 괄호는 세지 않는다. 닫히지 않으면 끝 위치다. */
function closingParen(text, from) {
  let depth = 1;
  let quote = null;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && (char === '\\' || char === '`')) index += 1;
      continue;
    }
    if (char === '\\' || char === '`') { index += 1; continue; }
    if (opensComment(text, index)) { index = commentEnd(text, index) - 1; continue; }
    if (char === '\'' || char === '"') quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')' && (depth -= 1) === 0) return index;
  }
  return text.length;
}

/**
 * 명령 치환 `$( … )` 들의 위치(`$` 의 start, 닫는 `)` 의 end)와 안쪽 명령(text). 바깥 치환만 돌려주고 안쪽 치환은 재귀 판정이 다시 찾는다.
 * 큰따옴표 안의 치환은 bash·PowerShell 이 실행하므로 센다. 작은따옴표 안, `\$`·`` `$ `` 로 이스케이프한 `$`, 따옴표 밖 셸 주석
 * (`git status # $(…)`) 안은 치환이 아니다.
 */
function substitutionSpans(text) {
  const found = [];
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === '\'') {
      if (char === '\'') quote = null;
      continue;
    }
    if (char === '\\' || char === '`') { index += 1; continue; }
    if (char === '"') { quote = quote ? null : '"'; continue; }
    if (!quote && char === '\'') { quote = '\''; continue; }
    if (!quote && opensComment(text, index)) { index = commentEnd(text, index) - 1; continue; }
    if (char !== '$' || text[index + 1] !== '(') continue;
    const end = closingParen(text, index + 2);
    found.push({ start: index, end, text: text.slice(index + 2, end) });
    index = end;
  }
  return found;
}

/** 명령 치환 `$( … )` 의 안쪽 명령들(substitutionSpans 의 text). */
export function commandSubstitutions(text) {
  return substitutionSpans(text).map((span) => span.text);
}

/** git 호출의 하위 명령 앞 전역 옵션 값(`-c k=v`·`--config-env=…`)과 하위 명령 뒤 인자를 원문 단어로 돌려준다(gitInvocation 과 같은 자리). */
function gitWords(code, raw) {
  const words = alignedWords(code, raw);
  let index = commandAt(words.map((word) => word.code)) + 1;
  const options = [];
  while (index < words.length && words[index].code.startsWith('-')) {
    const width = GIT_VALUE_OPTIONS.has(words[index].code) ? 2 : 1;
    options.push(...words.slice(index, index + width).map((word) => word.value));
    index += width;
  }
  return { options, args: words.slice(index + 1) };
}

/**
 * 이 git 호출이 작업 디렉터리가 아닌 저장소를 고르는가 — `--git-dir`·`--work-tree` 옵션이나 명령 앞 `GIT_DIR=`·`GIT_WORK_TREE=` 대입.
 * 그러면 cwd 로 본 판정(브랜치 끝 커밋이 원격에 있는가)이 실제 대상과 다를 수 있다. `-C` 는 evaluate 가 cwd 로 이미 옮긴다.
 */
function selectsOtherRepository(code, raw) {
  const { options } = gitWords(code, raw);
  if (options.some((option) => /^--(?:git-dir|work-tree)(?:=|$)/i.test(option))) return true;
  const words = alignedWords(code, raw);
  const at = commandAt(words.map((word) => word.code));
  return words.slice(0, at).some((word) => /^GIT_(?:DIR|WORK_TREE|COMMON_DIR)=/i.test(word.value));
}

/** 작업 트리 전체를 가리키는 pathspec — 이 경로로 `--only` 커밋하면 다른 작업의 변경이 모두 들어간다. */
const WHOLE_TREE_PATHSPECS = new Set(['.', './', './*', '..', '../', '*', ':', ':/', ':/*', ':(top)', ':(top).', ':(top)/', ':(top)*']);
const isWholeTreePathspec = (value) => WHOLE_TREE_PATHSPECS.has(value.replaceAll('\\', '/').toLowerCase());

/**
 * 이 git 호출의 경로 인자(`--` 가 있으면 그 뒤 전부, 없으면 옵션과 옵션 값이 아닌 단어) 가운데 작업 트리 전체를 가리키는 것이 있는가.
 * 값은 원문에서 읽어 따옴표 친 `":/"`·`'*'` 도 잡고, 옵션·`--` 는 가린 판으로 가려 메시지·주석 속 문구를 경로로 읽지 않는다.
 */
function namesWholeTree(code, raw, valued = new Set()) {
  const { args } = gitWords(code, raw);
  const dashes = args.findIndex((word) => word.code === '--');
  const paths = dashes >= 0
    ? args.slice(dashes + 1)
    : args.filter((word, index) => !word.code.startsWith('-') && !valued.has(args[index - 1]?.code));
  return paths.some((word) => isWholeTreePathspec(word.value));
}

/**
 * 병합·cherry-pick·revert·rebase(·am)가 충돌로 멈춘 상태인가. 이때 git 은 경로를 준 부분 커밋을 거부하므로
 * ("cannot do a partial commit during a merge/cherry-pick/rebase") `--only <경로>` 를 요구하면 안 된다.
 */
function sequencerInProgress(cwd) {
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
  const result = spawnGit(['rev-parse', ...markers.flatMap((marker) => ['--git-path', marker])], cwd);
  if (result.status !== 0) return false;
  return result.stdout.split(/\r?\n/).filter(Boolean).some((path) => existsSync(resolve(cwd, path.trim())));
}

/** bash `rm` 의 짧은 옵션 묶음 가운데 재귀(-r·-R)를 담은 것(-rf·-fR …). PowerShell `-Force` 는 다른 글자가 섞여 걸리지 않는다. */
const RM_RECURSIVE_CLUSTER = /^-[rRfidIv]*[rR][rRfidIv]*$/;
/** PowerShell 의 `-Recurse` 와 그 접두 약어(`-r`·`-rec`), `-Recurse:$true`. */
const PS_RECURSE = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$true)?$/i;

/**
 * 이 조각이 재귀로 지우는 대상 경로들(원문 값). 재귀 삭제가 아니면 빈 목록이다.
 * `rm -r`·`Remove-Item -Recurse`(별칭 ri·rd·rmdir·del·erase)·cmd `rmdir /s`, 그리고 `recursive: true` 를 준 node `rmSync`·`rmdirSync`·`rm` 을 본다.
 */
function recursiveDeleteTargets(code, raw) {
  const words = alignedWords(code, raw);
  const at = commandAt(words.map((word) => word.code));
  const name = (words[at]?.value ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  const args = words.slice(at + 1);
  if (name === 'node') {
    if (!/\b(?:rmSync|rmdirSync|rm|rmdir)\s*\(/.test(raw) || !/\brecursive\s*:\s*true\b/.test(raw)) return [];
    // 스크립트 속 문자열 리터럴은 따옴표 종류마다 따로 짝지어 읽는다(바깥 큰따옴표가 안쪽 작은따옴표 경로를 삼키지 않게).
    const literals = ['\'', '"', '`'].flatMap((quote) => [...raw.matchAll(new RegExp(`${quote}([^${quote}]*)${quote}`, 'g'))].map((match) => match[1]));
    const absolute = [...raw.matchAll(/[A-Za-z]:[\\/][^'"`\s,;()]*/g)].map((match) => match[0]);
    return [...literals, ...absolute].map((value) => value.replace(/\\\\/g, '\\'));
  }
  if (name === 'rm') {
    const recursive = args.some((word) => RM_RECURSIVE_CLUSTER.test(word.code) || /^--recursive$/i.test(word.code) || PS_RECURSE.test(word.code));
    return recursive ? args.filter((word) => !word.code.startsWith('-')).map((word) => word.value) : [];
  }
  if (['remove-item', 'ri', 'rd', 'rmdir', 'del', 'erase'].includes(name)) {
    // cmd 스위치는 띄어 쓰거나 붙여 쓴다(`/s /q`·`/s/q`).
    const switches = (word) => /^(?:\/[a-z])+$/i.test(word.code);
    const recursive = args.some((word) => PS_RECURSE.test(word.code) || (switches(word) && /\/s/i.test(word.code)));
    return recursive ? args.filter((word) => !word.code.startsWith('-') && !switches(word)).map((word) => word.value) : [];
  }
  return [];
}

/** 경로 비교용 정규형 — 절대 경로, 끝 구분자 없음, Windows 는 대소문자를 무시한다. */
function comparablePath(path) {
  const absolute = resolve(path).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/** 이 저장소의 작업 트리들(`git worktree list --porcelain`, 원본 checkout 포함)과 그 부모 디렉터리. 저장소가 아니면 빈 목록이다. */
function worktreeLayout(cwds) {
  const trees = new Set();
  for (const cwd of cwds) {
    const result = spawnGit(['worktree', 'list', '--porcelain'], cwd);
    if (result.status !== 0) continue;
    for (const line of result.stdout.split(/\r?\n/)) if (line.startsWith('worktree ')) trees.add(comparablePath(line.slice('worktree '.length)));
  }
  return { trees: [...trees], parents: [...new Set([...trees].map((tree) => dirname(tree)))] };
}

/**
 * 이 경로를 재귀로 지우면 작업 트리가 사라지는가 — 등록된 작업 트리이거나 그 조상, 작업 트리와 나란한 `wt-*` 디렉터리(등록이 풀린 잔재 포함),
 * `.git` 이 파일인 디렉터리(다른 저장소의 작업 트리). 저장소 안의 build/·임시 디렉터리는 해당하지 않는다.
 */
function deletesWorktree(target, layout) {
  const path = comparablePath(target);
  const inside = path.endsWith(sep) ? path : `${path}${sep}`;
  if (layout.trees.some((tree) => tree === path || tree.startsWith(inside))) return true;
  if (/^wt-/i.test(basename(path)) && layout.parents.includes(dirname(path))) return true;
  try { return statSync(join(path, '.git')).isFile(); } catch { return false; }
}

/**
 * 작업 디렉터리를 정할 수 없을 때(`cd $dir` 뒤 등) 이 상대 삭제 대상이 작업 트리일 수 있는가 — 보수적으로 묻는다. 지우는 마지막 이름이
 * 등록된 작업 트리의 이름이거나 `wt-*` 이면, 또는 이름 없이 디렉터리 자체(`.`·`..`·`*`)를 지우면 그렇다. 절대 경로는 cwd 와 무관해
 * deletesWorktree 가 그대로 본다.
 */
function mayDeleteWorktreeFromUnknownCwd(value, layout) {
  const path = fromMsysPath(value.replace(/^(?:\$\{?PWD\}?|\$\(pwd\)|%cd%)(?=[\\/]|$)/i, '.'));
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path)) return false;
  const name = basename(normalize(path.replace(/[\\/]\*$/, '')));
  if (['', '.', '..', '*'].includes(name)) return true;
  const comparable = process.platform === 'win32' ? name.toLowerCase() : name;
  return /^wt-/i.test(name) || layout.trees.some((tree) => basename(tree) === comparable);
}

/** 삭제 대상 원문 값을 cwd 기준 절대 경로로 바꾼다. 디렉터리 안 전체(`dir/*`·`*`)는 그 디렉터리를 비우는 것이라 디렉터리로 본다. */
function deleteTargetPath(value, cwd) {
  const path = fromMsysPath(expandWorkingDir(value, cwd));
  return resolve(cwd, path === '*' ? '.' : path.replace(/[\\/]\*$/, ''));
}

/** 기본 test 태스크에서 빠지는 태그(api-server/build.gradle 의 excludeTags)가 붙은 시험 클래스. */
function taggedClasses(cwd) {
  const top = repoTop(cwd);
  const base = top && join(top, 'api-server', 'src', 'test', 'java');
  const found = new Map();
  if (!base || !existsSync(base)) return found;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.java')) {
        const tag = /@Tag\("(governance-harness|schema-validation|vendor-conformance)"\)/.exec(readFileSync(path, 'utf8'))?.[1];
        if (tag) found.set(entry.name.slice(0, -'.java'.length), tag);
      }
    }
  };
  walk(base);
  return found;
}

/** 값을 다음 단어로 받는 Gradle 옵션 — 그 값(`--warning-mode fail` 의 fail)을 태스크로 읽지 않는다. */
const GRADLE_VALUE_OPTIONS = new Set(['--warning-mode', '--console', '-p', '--project-dir', '-x', '--exclude-task', '-I', '--init-script',
  '-c', '--settings-file', '-b', '--build-file', '-g', '--gradle-user-home', '--include-build', '--priority', '-F',
  '--dependency-verification', '--max-workers', '-D', '-P']);

/** 태그 시험을 빼는 기본 test 태스크(api-server/build.gradle 의 excludeTags)와, 그것을 포함하는 루트 집계 test 를 부르는 이름. */
const DEFAULT_TEST_TASKS = new Set(['test', ':test', 'api-server:test', ':api-server:test']);

/** `--tests` 값마다 그 값을 받는 Gradle 태스크(바로 앞 태스크)를 짝짓는다. */
function gradleTestFilters(raw) {
  const words = tokens(raw);
  const pairs = [];
  let task = null;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === '--tests' && index + 1 < words.length) { pairs.push({ task, filter: unquote(words[index + 1]) }); index += 1; }
    else if (word.startsWith('--tests=')) pairs.push({ task, filter: unquote(word.slice('--tests='.length)) });
    else if (GRADLE_VALUE_OPTIONS.has(word)) index += 1;
    else if (!word.startsWith('-') && !/gradlew/i.test(word)) task = word;
  }
  return pairs;
}

/**
 * [DEC-OPS-413] 대기열 없이 부르면 막는 전체 실행. 표적 실행(구체적 `--tests`, 파일을 적은 Vitest·node 시험, 목록만 보는 Playwright)은
 * 통과한다. 목록에 없는 태스크·스크립트와 변수로 만든 명령은 판정하지 않는다(가드 원칙 — 실행 기록이 뒤를 받친다).
 * 시험을 실행하는 Gradle 태스크는 build.gradle 의 dependsOn 에서 정했다(모듈별 jacocoTestReport 는 시험→보고서 finalizedBy 뿐이라 뺀다).
 */
const GRADLE_TEST_TYPE = (name) => ['test', 'harnessTest', 'schemaValidationTest'].includes(name) || /^vendor\w*Test$/.test(name);
const GRADLE_AGGREGATES = new Set(['check', 'build', 'onlineBuild', 'localGate', 'frontendUnitTest', 'pitest', 'jacocoRootReport',
  'jacocoOnlineReport', 'jacocoMigrationReport', 'jacocoOnlineReportInputs', 'jacocoMigrationReportInputs']);
const BROAD_TEST_FILTER = /^\*+(?:Tests?|IT)?\*?$/;
// 격리 E2E·DB 번들 생성은 벤더 증거 입력이라 스스로 줄을 서는 연결을 다음 벤더 재기록 묶음으로 미뤘다 — 그때까지 직접 부르면 여기서 막는다.
const ROOT_HEAVY_SCRIPTS = new Set(['test', 'test:ci', 'test:coverage', 'test:operational-contracts',
  'test:operational-contracts:core', 'test:operational-contracts:composer', 'test:e2e:isolated',
  'test:e2e:enterprise-task-lab', 'base:generate-db']);
const UNWRAPPED_ENTRY_SCRIPTS = /(?:^|[\\/])(run-isolated-e2e|generate-reusable-base-db)\.mjs$/i;
const FRONTEND_HEAVY_SCRIPTS = new Set(['test', 'test:coverage', 'test:e2e', 'test:e2e:full', 'test:e2e:coverage', 'test:e2e:ui', 'test:e2e:debug']);
const VITEST_VALUE_OPTIONS = new Set(['-c', '--config', '--project', '--dir', '-r', '--root', '--reporter', '--outputFile', '--pool', '-t',
  '--testNamePattern', '--environment', '--shard', '--maxWorkers', '--minWorkers', '--mode', '--exclude']);
const baseName = (value) => value.replaceAll('\\', '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|mjs|js)$/, '');

function gradleRunsAllTests(values) {
  const tasks = [];
  for (let index = 0; index < values.length; index += 1) {
    const word = values[index];
    if (word === '--tests' && index + 1 < values.length) { tasks.at(-1)?.filters.push(values[index + 1]); index += 1; }
    else if (word.startsWith('--tests=')) tasks.at(-1)?.filters.push(word.slice('--tests='.length));
    else if (GRADLE_VALUE_OPTIONS.has(word)) index += 1;
    else if (!word.startsWith('-')) tasks.push({ name: word.split(':').pop(), filters: [] });
  }
  // 여러 --tests 는 합집합이다 — 넓은 필터가 하나라도 있으면 전체 실행이다(Codex 43 지적 7).
  return tasks.some(({ name, filters }) => GRADLE_AGGREGATES.has(name) || /CoverageVerification$/.test(name)
    || (GRADLE_TEST_TYPE(name) && (!filters.length || filters.some((filter) => BROAD_TEST_FILTER.test(filter)))));
}

function vitestRunsAll(values) {
  if (values[0] === 'related' || values.includes('--list')) return false;
  for (let index = 0; index < values.length; index += 1) {
    const word = values[index];
    if (VITEST_VALUE_OPTIONS.has(word)) { index += 1; continue; }
    if (!word.startsWith('-') && !['run', 'watch', 'dev'].includes(word)) return false;
  }
  return true;
}

const playwrightRunsTests = (values) => values[0] === 'test' && !values.includes('--list');

/**
 * 명령 단어들(따옴표를 벗긴 값)이 대기열 밖의 전체 실행이면 그 종류, 아니면 null. cwd 는 npm·pnpm 스크립트가 어느 패키지의 것인지
 * 정한다 — 디렉터리 옵션(`-C`·`--dir`·`--prefix`·`--filter`)이 없으면 cwd 의 패키지다(Codex 43 지적 6: 루트 pnpm 실행).
 */
export function heavyRunKind(values, { cwd = '' } = {}) {
  let at = 0;
  while (at < values.length && /^[A-Za-z_]\w*=/.test(values[at])) at += 1;
  const [command, ...args] = values.slice(at);
  if (!command) return null;
  const name = baseName(command);
  if (name === 'gradlew') return gradleRunsAllTests(args) ? 'gradle' : null;
  if (name === 'vitest') return vitestRunsAll(args) ? 'vitest' : null;
  if (name === 'playwright' || (name === 'cli' && /playwright/i.test(command))) return playwrightRunsTests(args) ? 'playwright' : null;
  if (name === 'npx' || name === 'cross-env' || name === 'cross-env-shell') {
    let index = 0;
    while (index < args.length && args[index].startsWith('-')) index += 1;
    return heavyRunKind(args.slice(index), { cwd });
  }
  if (name === 'node') {
    const test = args.indexOf('--test');
    if (test >= 0) {
      const files = args.slice(test + 1).filter((word) => !word.startsWith('-'));
      return !files.length || files.some((file) => /[*?]/.test(file)) ? 'node-test' : null;
    }
    const script = args.find((word) => !word.startsWith('-'));
    if (script && UNWRAPPED_ENTRY_SCRIPTS.test(script)) return baseName(script);
    return script && /vitest|playwright/i.test(script) ? heavyRunKind([script, ...args.slice(args.indexOf(script) + 1)]) : null;
  }
  if (name === 'pnpm' || name === 'npm') {
    let index = 0;
    let directory = null;
    let filtered = false;
    for (; index < args.length && args[index].startsWith('-'); index += 1) {
      if (['-C', '--dir', '--prefix'].includes(args[index])) { directory = args[index + 1] ?? ''; index += 1; }
      else if (args[index] === '--filter') { filtered = true; index += 1; }
    }
    // 디렉터리 옵션은 cwd 기준으로 푼다(`-C .`·`-C frontend/.`, Codex 44 지적 4). --filter 는 패키지 선택자라 어느 패키지인지 모르면 둘 다 본다.
    const target = (directory === null ? cwd : resolve(cwd || '.', directory)).replaceAll('\\', '/').replace(/\/+$/, '');
    const frontend = /(?:^|\/)frontend$/i.test(target);
    const verb = args[index];
    if (verb === 'exec' || verb === 'dlx') return heavyRunKind(args.slice(index + 1), { cwd });
    if (name === 'pnpm' && (verb === 'vitest' || verb === 'playwright')) return heavyRunKind(args.slice(index), { cwd });
    const script = ['run', 'run-script'].includes(verb) ? args[index + 1] : (verb === 't' ? 'test' : verb);
    const rest = args.slice(index + (['run', 'run-script'].includes(verb) ? 2 : 1)).filter((word) => word !== '--');
    if (!script) return null;
    const heavy = filtered ? new Set([...FRONTEND_HEAVY_SCRIPTS, ...ROOT_HEAVY_SCRIPTS]) : (frontend ? FRONTEND_HEAVY_SCRIPTS : ROOT_HEAVY_SCRIPTS);
    if (!heavy.has(script)) return null;
    // 프런트 단위 시험 스크립트에 파일을 더하면 그 파일만 돈다. E2E·루트 Gradle·운영 계약은 인자와 관계없이 전체다.
    return frontend && ['test', 'test:coverage'].includes(script) && !vitestRunsAll(rest) ? null : `${name}-${script}`;
  }
  return null;
}

/** 대기열을 끄는 대입(`K=V cmd`·`export`·`set`·`setx`·`env`·`cross-env`·PowerShell `$env:`)이나 `confirm-idle` 호출인가. */
function bypassesHeavyRunQueue(code, raw) {
  if (/\$env:EGOV_HEAVY_RUN_QUEUE\s*=/i.test(code)) return true;
  const words = alignedWords(code, raw);
  const values = words.map((word) => unquote(word.text.replace(/^&/, '')));
  const at = commandAt(words.map((word) => word.code));
  const names = /^EGOV_HEAVY_RUN_QUEUE(?:=|$)/i;
  if (values.slice(0, at).some((value) => names.test(value))) return true;
  const command = baseName(values[at] ?? '');
  if (['export', 'set', 'setx', 'env', 'npx', 'cross-env', 'cross-env-shell'].includes(command)
    && values.slice(at + 1).some((value) => names.test(value))) return true;
  return values.some((value, index) => /(?:^|[\\/])heavy-run-queue\.mjs$/i.test(value) && values[index + 1] === 'confirm-idle');
}

/** 하네스·스키마 태그 시험을 가리키는 필터인가. `Class`·`pkg.Class`·`pkg.Class.method`·`*Class*` 를 받는다. */
function namesTaggedClass(filter, tagged) {
  const parts = filter.split('.').map((part) => part.replace(/\*/g, ''));
  const candidates = parts.slice(-2).filter(Boolean);
  return candidates.some((simple) => [...tagged.keys()].some((name) => name === simple || (filter.includes('*') && name.includes(simple))));
}

/** `$PWD`·`${PWD}`·`$(pwd)`·`%cd%` 로 시작하는 마운트 원천을 작업 디렉터리로 바꾼다. */
const expandWorkingDir = (source, cwd) => source.replace(/^(?:\$\{?PWD\}?|\$\(pwd\)|%cd%)/i, cwd.replaceAll('\\', '/'));

/**
 * 조각의 명령 이름(name)과 그 뒤 단어들(args, alignedWords). 이름은 원문에서 따옴표를 벗겨 읽는다 — PowerShell 은 공백이 있는 실행 파일
 * 경로를 따옴표로 감싸 호출 연산자로 부른다(`& "C:\Program Files\GitHub CLI\gh.exe" …`). 띄어 쓴 `&` 는 commandAt 이 건너뛰고 붙여 쓴
 * `&"…"` 는 여기서 벗긴다. 가린 판만 읽으면 따옴표 친 경로가 밑줄이 되어 명령 이름을 놓친다.
 */
function invokedCommand(code, raw) {
  const words = alignedWords(code, raw);
  const at = commandAt(words.map((word) => word.code));
  return words[at] ? { name: unquote(words[at].text.replace(/^&/, '')), args: words.slice(at + 1) } : null;
}

/** 값을 다음 단어로 받는 gh 옵션 — 하위 명령 앞에 둔 `-R OWNER/REPO` 의 저장소를 하위 명령으로 읽지 않는다. `--repo=…` 는 한 단어다. */
const GH_VALUE_OPTIONS = new Set(['-R', '--repo']);

/**
 * gh 호출이면 앞의 두 하위 명령 단어(`pr`·`checks`)와 그 뒤 인자. gh 는 하위 명령 앞·사이의 옵션(`gh -R o/r pr checks`·
 * `gh pr --repo=o/r checks`)도 받으므로 옵션과 그 값을 건너뛰고 센다. gh 가 아니면 null.
 */
function ghInvocation(code, raw) {
  const command = invokedCommand(code, raw);
  if (!command || !/(^|[\\/])gh(\.exe)?$/i.test(command.name)) return null;
  const { args } = command;
  const subcommands = [];
  let index = 0;
  while (index < args.length && subcommands.length < 2) {
    const { value } = args[index];
    if (!value.startsWith('-')) subcommands.push(value);
    index += GH_VALUE_OPTIONS.has(value) ? 2 : 1;
  }
  return { subcommands, args: args.slice(index) };
}

/** gh(pflag)가 거짓으로 읽는 불리언 값(strconv.ParseBool 의 0·f·false) — `--watch=false`·`--watch=0` 은 감시하지 않는다. */
const FALSE_FLAG_VALUE = /^(?:0|f|false)$/i;

/** 인자 가운데 감시를 켜는 `--watch` 가 있는가 — 값 없는 `--watch` 와 거짓이 아닌 값(`--watch=true`). 값은 따옴표를 벗겨 읽는다. */
const requestsWatch = (args) => args.some(({ value }) => value === '--watch'
  || (value.startsWith('--watch=') && !FALSE_FLAG_VALUE.test(unquote(value.slice('--watch='.length)))));

/** 값이 없는 문서용 dotenv 견본의 끝 이름 — 키 이름과 형식만 담아 저장소에 추적된다(`.env.example`·`frontend/.env.example`). */
const DOTENV_SAMPLE = /\.(?:example|sample|template|dist)$/i;

/**
 * 이 값이 dotenv 파일을 가리키는가 — 마지막 이름이 `.env`·`.env.<무엇>`(`.env.local`·`.env.production`)이거나 그것을 고르는 glob
 * (`.env*`·`.env.?`)이고 문서용 견본이 아닐 때다. 경로(`./.env`·`frontend\.env.local`·`D:\…\.env`)는 마지막 이름만 보고,
 * PowerShell 배열(`.env,.env.local`)은 항목마다 본다.
 */
function namesDotenv(value) {
  return value.split(',').some((item) => {
    const name = item.split(/[\\/]/).at(-1).toLowerCase();
    if (!name.startsWith('.env')) return false;
    const rest = name.slice('.env'.length);
    return (rest === '' || ['.', '*', '?', '['].includes(rest[0])) && !DOTENV_SAMPLE.test(name);
  });
}

/**
 * GNU getopt_long 식으로 옵션을 읽는 명령(grep·rg·sed·awk)의 옵션 표. 옵션은 앞에서부터 차례로 읽는다 — 값을 받는 옵션이 먹은 값
 * (`grep -e DB -e -q .env` 의 `-q`)은 옵션이 아니다. 짧은 옵션 묶음(`-rnq`)은 글자마다 읽고, 값을 받는 글자를 만나면 묶음의 나머지
 * (`-eDB`·`-m1`)나, 없으면 다음 단어가 그 값이다.
 *   shortRequired — 값을 반드시 받는 짧은 옵션 글자. shortOptional — 값을 같은 묶음에 붙여서만 받는 글자(sed `-i[SUFFIX]`).
 *   required·optional·flags — 긴 옵션 이름. required 는 `--x=v`·`--x v` 를, optional 은 `--x=v` 만 받는다(GNU grep `--color[=WHEN]`).
 *   abbreviations — getopt_long 처럼 긴 옵션의 모호하지 않은 앞부분을 받는다(GNU grep `--reg` = `--regexp`). 그 판정에 쓰도록 flags 에
 *   값 없는 긴 옵션을 적는다 — 표가 실제보다 적으면 실제로는 모호해 명령이 실패하는 앞부분만 하나로 읽으므로 출력 판정을 틀리지 않는다.
 */
const gnuOptions = ({ shortRequired, shortOptional = '', required = [], optional = [], flags = [], abbreviations = false }) => Object.freeze({
  shortRequired, shortOptional, abbreviations,
  long: new Map([...required.map((name) => [name, 'required']), ...optional.map((name) => [name, 'optional']), ...flags.map((name) => [name, 'flag'])]),
});

/** GNU grep(egrep·fgrep) 3.x — `--color` 는 값을 `=WHEN` 으로 붙여서만 받는다(`grep --color never .env` 의 never 는 패턴이다). `-T` 는 값이 없다. */
const GNU_GREP_OPTIONS = gnuOptions({ shortRequired: 'ABCDXdefm', abbreviations: true,
  required: ['after-context', 'before-context', 'binary-files', 'context', 'devices', 'directories', 'exclude', 'exclude-dir', 'exclude-from',
    'file', 'group-separator', 'include', 'label', 'max-count', 'regexp'],
  optional: ['color', 'colour'],
  flags: ['basic-regexp', 'binary', 'byte-offset', 'count', 'dereference-recursive', 'extended-regexp', 'files-with-matches', 'files-without-match',
    'fixed-strings', 'help', 'ignore-case', 'initial-tab', 'invert-match', 'line-buffered', 'line-number', 'line-regexp', 'no-filename',
    'no-group-separator', 'no-ignore-case', 'no-messages', 'null', 'null-data', 'only-matching', 'perl-regexp', 'quiet', 'recursive', 'silent',
    'text', 'version', 'with-filename', 'word-regexp'] });

/** ripgrep 14 — 값을 받는 옵션은 `--x v`·`--x=v`·`-gV`·`-g V` 를 모두 받고(`rg --color never`), 긴 옵션의 앞부분은 받지 않는다. `-E` 는 인코딩이다. */
const RG_OPTIONS = gnuOptions({ shortRequired: 'ABCEMTdefgjmrt',
  required: ['after-context', 'before-context', 'color', 'colors', 'context', 'context-separator', 'dfa-size-limit', 'encoding', 'engine',
    'field-context-separator', 'field-match-separator', 'file', 'generate', 'glob', 'hostname-bin', 'hyperlink-format', 'iglob', 'ignore-file',
    'max-columns', 'max-count', 'max-depth', 'maxdepth', 'max-filesize', 'path-separator', 'pre', 'pre-glob', 'regex-size-limit', 'regexp',
    'replace', 'sort', 'sortr', 'threads', 'type', 'type-add', 'type-clear', 'type-not'] });

/** GNU sed 4.x — `-i` 의 접미사는 붙여서만 받는다(`-in` 은 접미사 n 인 제자리 편집이다). */
const SED_OPTIONS = gnuOptions({ shortRequired: 'efl', shortOptional: 'i', abbreviations: true,
  required: ['expression', 'file', 'line-length'], optional: ['in-place'],
  flags: ['binary', 'debug', 'follow-symlinks', 'help', 'null-data', 'posix', 'quiet', 'regexp-extended', 'sandbox', 'separate', 'silent',
    'unbuffered', 'version', 'zero-terminated'] });

/** GNU awk 5.x. */
const AWK_OPTIONS = gnuOptions({ shortRequired: 'EFefilv', shortOptional: 'DLdop', abbreviations: true,
  required: ['assign', 'exec', 'field-separator', 'file', 'include', 'load', 'source'],
  optional: ['debug', 'dump-variables', 'lint', 'pretty-print', 'profile'],
  flags: ['bignum', 'characters-as-bytes', 'copyright', 'csv', 'gen-pot', 'help', 'lint-old', 'no-optimize', 'non-decimal-data', 'optimize',
    'posix', 're-interval', 'sandbox', 'trace', 'traditional', 'use-lc-numeric', 'version'] });

/**
 * 긴 옵션 이름 — 표에 그대로 있으면 그 이름, 아니면(abbreviations) 그 앞부분으로 시작하는 옵션들이 모두 같은 종류일 때 첫 옵션
 * (`--col` 은 같은 옵션인 color·colour 다). 모르는 이름은 쓴 그대로 둔다 — 값 없는 옵션으로 읽힌다.
 */
function longOptionName(table, typed) {
  if (table.long.has(typed) || !table.abbreviations || !typed) return typed;
  const candidates = [...table.long.keys()].filter((name) => name.startsWith(typed));
  const kinds = new Set(candidates.map((name) => table.long.get(name)));
  return candidates.length && kinds.size === 1 ? candidates[0] : typed;
}

/** GNU 식 옵션 단어 하나(와 값으로 먹는 다음 단어)를 옵션들({ name, value })로 읽는다. 값이 없는 옵션의 value 는 undefined 다. */
function readGnuOption(table, args, index) {
  const { value } = args[index];
  const next = () => args[index + 1]?.value ?? '';
  if (value.startsWith('--')) {
    const equals = value.indexOf('=');
    const name = longOptionName(table, (equals < 0 ? value : value.slice(0, equals)).slice(2));
    const takesNext = equals < 0 && table.long.get(name) === 'required';
    return { options: [{ name: `--${name}`, value: takesNext ? next() : (equals < 0 ? undefined : value.slice(equals + 1)) }], width: takesNext ? 2 : 1 };
  }
  const options = [];
  for (let at = 1; at < value.length; at += 1) {
    const name = `-${value[at]}`;
    const rest = value.slice(at + 1);
    if (table.shortRequired.includes(value[at])) {
      options.push({ name, value: rest || next() });
      return { options, width: rest ? 1 : 2 };
    }
    if (table.shortOptional.includes(value[at])) {
      options.push({ name, value: rest });
      return { options, width: 1 };
    }
    options.push({ name });
  }
  return { options, width: 1 };
}

/**
 * PowerShell 매개변수 이름(소문자) — 값을 받는 매개변수(paths·pattern·valued 순)의 앞부분이면 그 매개변수다(`-Pa:.env` 는 -Path).
 * 실제로 모호한 앞부분(Select-String 의 `-Pat`)은 PowerShell 이 거부하므로 어느 쪽으로 읽어도 출력은 없다 — 파일 쪽을 먼저 본다.
 */
function psParameterName(spec, typed) {
  const known = [spec.paths, spec.pattern, spec.valued].flatMap((set) => (set ? [...set] : []));
  if (known.includes(typed) || typed.length < 2) return typed;
  return known.find((name) => name.startsWith(typed)) ?? typed;
}

/** PowerShell 매개변수 단어 하나 — `-Name 값`·`-Name:값`·`-Name: 값`·`-Name:"값"`(대소문자 무시). 스위치는 `-Quiet:$false` 처럼 값을 붙일 수 있다. */
function readPsOption(spec, args, index) {
  const { value } = args[index];
  const colon = value.indexOf(':');
  const name = psParameterName(spec, (colon < 0 ? value : value.slice(0, colon)).toLowerCase());
  const next = { options: [{ name, value: args[index + 1]?.value ?? '' }], width: 2 };
  if (colon >= 0) return value.length > colon + 1 ? { options: [{ name, value: unquote(value.slice(colon + 1)) }], width: 1 } : next;
  return [spec.paths, spec.pattern, spec.valued].some((set) => set?.has(name)) ? next : { options: [{ name }], width: 1 };
}

/** findstr 옵션(`/i`·`-i`) — `/c:문자열`·`/g:파일` 처럼 콜론에 붙은 값은 이름을 `/c:` 로 읽는다. */
function readSlashOption(_spec, args, index) {
  const { value } = args[index];
  const attached = /^\/([A-Za-z]):/.exec(value);
  return { options: [{ name: attached ? `/${attached[1].toLowerCase()}:` : value.toLowerCase() }], width: 1 };
}

/** 옵션 읽는 법(spec.style). 없으면 옵션은 값 없는 단어 하나다(`head -n 3 .env` 의 3 은 위치 인자로 남아 파일 쪽으로 센다). */
const OPTION_READERS = Object.freeze({
  gnu: (spec, args, index) => readGnuOption(spec.options, args, index),
  ps: readPsOption,
  findstr: readSlashOption,
});
const readPlainOption = (_spec, args, index) => ({ options: [{ name: args[index].value }], width: 1 });

/** grep·rg 가 내용 대신 참·거짓·개수·파일 이름만 내는 옵션. 대문자 `-C`(문맥)·rg 의 `-L`(링크 따라가기)은 아니다. */
const GREP_SILENT = new Set(['-q', '-c', '-l', '--quiet', '--silent', '--count', '--files-with-matches']);
/** PowerShell 이 참으로 읽는 스위치 값(`-Quiet:$true`·`-Quiet:1`). `-Quiet:$false` 는 내용을 출력한다. */
const PS_TRUE = /^(?:\$true|1)$/i;
const PS_PATHS = new Set(['-path', '-literalpath', '-lp', '-pspath']);

/**
 * 파일 내용을 그대로 출력하는 명령과 그 인자 읽는 법. 이름은 실행 파일 경로·`.exe` 를 벗겨 소문자로 찾는다(PowerShell 별칭 gc·sls·type 포함).
 *   style — 옵션 읽는 법(gnu·ps·findstr, 없으면 값 없는 단어). gnu 는 options 의 표로 읽는다.
 *   patternFirst — 첫 위치 인자가 파일이 아니라 패턴·스크립트다(`grep DB .env`). pattern 옵션으로 주면 위치 인자가 모두 파일이다.
 *   pattern — 패턴·스크립트를 주는 옵션 이름. paths — 값이 파일인 옵션(PowerShell `-Path`). valued — 값을 다음 단어로 받는 그 밖의 옵션(ps).
 *   silences — 실제 옵션({ name, value })이 내용을 내지 않게 하는가. 다른 옵션이 값으로 먹은 단어는 옵션이 아니다.
 */
const PLAIN_PRINTER = Object.freeze({});
const PS_PRINTER = Object.freeze({ style: 'ps', paths: PS_PATHS });
const GREP_PRINTER = Object.freeze({ style: 'gnu', options: GNU_GREP_OPTIONS, patternFirst: true, pattern: new Set(['-e', '--regexp', '-f', '--file']),
  silences: ({ name }) => GREP_SILENT.has(name) });
const CONTENT_PRINTERS = new Map([
  ...['cat', 'tac', 'type', 'more', 'less', 'head', 'tail', 'nl', 'od', 'xxd', 'hexdump', 'strings', 'base64', 'bat', 'cut', 'sort', 'diff']
    .map((name) => [name, PLAIN_PRINTER]),
  ...['get-content', 'gc', 'format-hex', 'fhx'].map((name) => [name, PS_PRINTER]),
  ...['grep', 'egrep', 'fgrep'].map((name) => [name, GREP_PRINTER]),
  ['rg', Object.freeze({ ...GREP_PRINTER, options: RG_OPTIONS })],
  ...['select-string', 'sls'].map((name) => [name, { style: 'ps', patternFirst: true, pattern: new Set(['-pattern']), paths: PS_PATHS,
    valued: new Set(['-context', '-encoding', '-include', '-exclude', '-culture']),
    silences: ({ name: option, value }) => option === '-quiet' && (value === undefined || PS_TRUE.test(value)) }]),
  // `sed -i` 는 파일을 고쳐 쓰고 출력하지 않는다. 값 없는 짧은 옵션과 묶인 `-ni` 도 같다.
  ['sed', { style: 'gnu', options: SED_OPTIONS, patternFirst: true, pattern: new Set(['-e', '--expression', '-f', '--file']),
    silences: ({ name }) => name === '-i' || name === '--in-place' }],
  ...['awk', 'gawk'].map((name) => [name, { style: 'gnu', options: AWK_OPTIONS, patternFirst: true,
    pattern: new Set(['-f', '--file', '-e', '--source', '-E', '--exec']) }]),
  ['findstr', { style: 'findstr', patternFirst: true, pattern: new Set(['/c:', '/g:']) }],
]);

/** 출력 리디렉션(`>`·`>>`·`2>`·`*>`·`&>`) — 뒤의 대상은 쓰는 파일이지 읽는 파일이 아니다(`cat .env.example > .env`). */
const OUTPUT_REDIRECT = /^[0-9*&]?>{1,2}/;

/**
 * 내용 출력 명령이 읽는 파일들(원문 값) — 위치 인자·경로 옵션 값·입력 리디렉션(`< .env`). 옵션은 앞에서부터 차례로 읽어 값으로 먹은 단어를
 * 건너뛰고, 내용을 내지 않게 하는 옵션이 실제 옵션으로 있으면 빈 목록이다. `-` 하나는 표준 입력·패턴인 위치 인자다.
 */
function printedFiles(spec, args) {
  const read = OPTION_READERS[spec.style] ?? readPlainOption;
  const isOption = ({ code }) => (code.length > 1 && code.startsWith('-')) || (spec.style === 'findstr' && /^\/[A-Za-z]/.test(code));
  const files = [];
  const positional = [];
  let patternGiven = false;
  let silenced = false;
  let optionsEnd = false;
  for (let index = 0; index < args.length; index += 1) {
    const { code, value } = args[index];
    const redirect = OUTPUT_REDIRECT.exec(code);
    if (redirect) { if (redirect[0] === code) index += 1; continue; }
    if (code.startsWith('<') && !code.startsWith('<<')) {
      const target = code === '<' ? args[(index += 1)]?.value : value.slice(1);
      if (target) files.push(target);
      continue;
    }
    if (!optionsEnd && code === '--') { optionsEnd = true; continue; }
    if (optionsEnd || !isOption(args[index])) { positional.push(value); continue; }
    const { options, width } = read(spec, args, index);
    index += width - 1;
    for (const option of options) {
      if (spec.pattern?.has(option.name)) patternGiven = true;
      else if (spec.paths?.has(option.name)) files.push(option.value ?? '');
      if (spec.silences?.(option)) silenced = true;
    }
  }
  if (silenced) return [];
  return [...files, ...(spec.patternFirst && !patternGiven ? positional.slice(1) : positional)];
}

/** 값을 다음 단어로 받는 docker 전역 옵션과 compose 옵션 — 그 값(`--env-file .env`·`-p config`)을 하위 명령으로 읽지 않는다. */
const DOCKER_VALUE_OPTIONS = new Set(['-c', '--context', '--config', '-H', '--host', '-l', '--log-level']);
const COMPOSE_VALUE_OPTIONS = new Set(['-f', '--file', '-p', '--project-name', '--env-file', '--profile', '--project-directory', '--ansi',
  '--progress', '--parallel']);
/**
 * 해석한 설정 대신 이름만 내거나 검증만 하는 `compose config` 불리언 옵션(`-q` 는 `--quiet`). 값을 붙이면 pflag 의 ParseBool 로 읽는다 —
 * 값이 없거나 참(`true`·`1`·`t`)일 때만 설정을 내지 않고, `--quiet=false`·`--services=0`·빈 값은 설정을 출력한다.
 * `--environment`·`--variables` 는 값을 낸다.
 */
const COMPOSE_CONFIG_NAMES_ONLY = new Set(['--quiet', '--services', '--volumes', '--networks', '--images', '--profiles', '--models']);
/** 값을 받는 `compose config` 옵션 — 값(`--format json`)을 건너뛴다. `--hash` 는 값이 비지 않을 때만 해시를 내고, `--format`·`-o` 는 설정을 옮긴다. */
const COMPOSE_CONFIG_VALUED = new Set(['--hash', '--format', '-o', '--output']);
const TRUE_FLAG_VALUE = /^(?:1|t|true)$/i;

/**
 * `docker compose … config`(·옛 별칭 `convert`·독립 `docker-compose`)가 해석한 설정을 출력하는가 — compose 는 프로젝트 디렉터리의 .env 를
 * 기본으로 읽고(`--env-file` 이 없어도) `${DB_PASSWORD}` 같은 보간과 env_file 의 값을 풀어 낸다. 이름만 내는 옵션이 켜져 있으면 아니다
 * (같은 옵션을 거듭 주면 pflag 처럼 마지막 값이 이긴다).
 */
function composeConfigPrints(name, args) {
  let index = 0;
  if (name === 'docker') {
    while (index < args.length && args[index].value.startsWith('-')) index += DOCKER_VALUE_OPTIONS.has(args[index].value) ? 2 : 1;
    if (args[index]?.value !== 'compose') return false;
    index += 1;
  } else if (name !== 'docker-compose') return false;
  while (index < args.length && args[index].value.startsWith('-')) index += COMPOSE_VALUE_OPTIONS.has(args[index].value) ? 2 : 1;
  if (!['config', 'convert'].includes(args[index]?.value)) return false;
  const namesOnly = new Map();
  for (let at = index + 1; at < args.length && args[at].value !== '--'; at += 1) {
    const { value } = args[at];
    const equals = value.indexOf('=');
    const flag = equals < 0 ? value : value.slice(0, equals);
    const option = flag === '-q' ? '--quiet' : flag;
    const attached = equals < 0 ? undefined : unquote(value.slice(equals + 1));
    if (COMPOSE_CONFIG_NAMES_ONLY.has(option)) {
      namesOnly.set(option, attached === undefined || TRUE_FLAG_VALUE.test(attached));
    } else if (COMPOSE_CONFIG_VALUED.has(option)) {
      if (attached === undefined) at += 1;
      if (option === '--hash') namesOnly.set(option, (attached ?? args[at]?.value ?? '') !== '');
    }
  }
  return ![...namesOnly.values()].some(Boolean);
}

/** PowerShell 이 .NET 으로 파일 전체를 읽는 호출(`[IO.File]::ReadAllText('.env')`). 호출 이름은 가린 판에서, 첫 인자는 원문에서 읽는다. */
const DOTNET_FILE_READ = /\[(?:System\.)?IO\.File\]::(?:ReadAllText|ReadAllLines|ReadAllBytes|ReadLines)\s*\(\s*/gi;
const dotnetReadTargets = (code, raw) => [...code.matchAll(DOTNET_FILE_READ)]
  .map((match) => unquote(/^(?:'[^']*'|"[^"]*"|[^\s,)]+)/.exec(raw.slice(match.index + match[0].length))?.[0] ?? ''));

/**
 * 조각 안에서 명령이 시작하는 자리(start)와 끝(end) — 조각 처음과, 따옴표 밖의 `(`·`{`·백틱 바로 뒤. 괄호 묶음(`(gc .env) -match …`)·
 * 스크립트 블록(`if (…) { Get-Content .env }`)·프로세스 치환(`<(cat .env)`)·bash 백틱 치환의 첫 단어도 명령 자리다. 열린 묶음은 같은 종류의
 * 닫는 글자에서 끊는다. 조각 처음은 끊지 않는다 — 변수 괄호(`cat ${HOME}/.env`)의 `}` 에서 피연산자가 잘리지 않게 한다.
 */
function commandStarts(code) {
  const closers = { '(': ')', '{': '}', '`': '`' };
  const starts = [{ start: 0, end: code.length }];
  for (let index = 0; index < code.length; index += 1) {
    const closer = closers[code[index]];
    if (!closer) continue;
    const close = code.indexOf(closer, index + 1);
    starts.push({ start: index + 1, end: close < 0 ? code.length : close });
  }
  return starts;
}

/** 명령 자리 앞의 PowerShell 대입(`$s = …`·`$env:X=…`) — 대입한 명령도 실행된다. */
const PS_ASSIGNMENT = /^\s*\$[\w:]+\s*=\s*/;

/** 이 조각이 dotenv 파일의 내용을 출력하는가(env-file-read). */
function readsDotenv(code, raw) {
  if (dotnetReadTargets(code, raw).some(namesDotenv)) return true;
  return commandStarts(code).some(({ start, end }) => {
    const from = start + (PS_ASSIGNMENT.exec(code.slice(start, end))?.[0].length ?? 0);
    const command = invokedCommand(code.slice(from, end), raw.slice(from, end));
    if (!command) return false;
    const name = command.name.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    if (composeConfigPrints(name, command.args)) return true;
    const spec = CONTENT_PRINTERS.get(name);
    return spec !== undefined && printedFiles(spec, command.args).some(namesDotenv);
  });
}

/**
 * 규칙 표. 각 규칙은 명령 조각 하나와 맥락(cwd·원문 전체)을 받아 걸리면 사유를 돌려준다.
 * why 는 근거가 된 실제 사고, fix 는 대신 쓸 방법이다 — 오류 메시지가 고칠 방법을 말해야 같은 실수가 반복되지 않는다.
 */
export const RULES = Object.freeze([
  {
    id: 'git-no-verify', decision: 'ask',
    why: 'git 훅(gitleaks·pre-push 검증)을 건너뛴다 — 훅 우회는 사용자가 명시적으로 허락한 경우만 한다.',
    fix: '훅이 막은 원인을 고친다. 오탐이면 사용자에게 알리고 승인을 받는다.',
    match: ({ git }) => git && ['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'pull'].includes(git.sub)
      && (hasFlag(git.args, '--no-verify') || (git.sub === 'commit' && hasShortFlag(git.args, 'n'))),
  },
  {
    id: 'git-hook-bypass', decision: 'ask',
    why: '`--no-verify` 말고도 훅을 끄는 길이 있다 — SKIP_HOOKS·SKIP_HARNESS 환경 변수, `git -c core.hooksPath=…`, core.hooksPath 해제·변경(.githooks/README.md 「우회」). SOP §6.2 는 사용자가 명시적으로 지시한 경우만 허락한다.',
    fix: '훅이 막은 원인을 고친다. 우회가 꼭 필요하면 사용자에게 설명하고 지시를 받는다. core.hooksPath 는 상대 경로 `.githooks` 로만 둔다(SOP §6.6).',
    match: ({ git, code, raw }) => {
      if (setsHookSkipVariable(raw)) return true;
      if (!git) return false;
      // 하위 명령 앞 전역 옵션만 본다 — 커밋 메시지에 적은 `-c core.hooksPath=…` 는 명령이 아니다.
      const { options, args } = gitWords(code, raw);
      // `-c k=v` 와 값을 붙인 `-ck=v`, `--config-env=k=ENV` 를 모두 읽는다.
      if (options.some((option) => /^(?:-c|--config-env=)?core\.hookspath=/i.test(option))) return true;
      if (git.sub !== 'config') return false;
      // 값은 원문에서 읽고 동작은 위치로 가린다 — 값 자체가 `get` 인 `git config core.hooksPath get` 은 설정이다.
      // Git 2.46 의 하위 명령 형태(`get`·`set`·`unset`)와 섹션째 지우기·이름 바꾸기도 본다.
      const flags = args.filter((word) => word.code.startsWith('-')).map((word) => word.value.toLowerCase());
      const positional = args.filter((word) => !word.code.startsWith('-')).map((word) => word.value);
      const verbs = ['get', 'set', 'unset', 'list', 'remove-section', 'rename-section'];
      const verb = verbs.includes(positional[0]?.toLowerCase()) ? positional.shift().toLowerCase() : null;
      const lower = positional.map((value) => value.toLowerCase());
      const sectionOp = ['remove-section', 'rename-section'].includes(verb) || flags.some((flag) => /^--(?:remove|rename)-section$/.test(flag));
      if (sectionOp) return lower[0] === 'core';
      const at = lower.indexOf('core.hookspath');
      if (at < 0) return false;
      if (['get', 'list'].includes(verb) || flags.some((flag) => ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(flag))) return false;
      if (verb === 'unset' || flags.some((flag) => ['--unset', '--unset-all'].includes(flag))) return true;
      // 읽기(값 없음)와 상대 경로 `.githooks` 로 되돌리는 설정만 통과한다.
      return positional[at + 1] !== undefined && positional[at + 1] !== '.githooks';
    },
  },
  {
    id: 'git-force-push', decision: 'ask',
    why: '강제 푸시는 원격 이력을 덮는다 — AGENTS.md 가 사전 설명과 승인을 요구한다.',
    fix: '대상 브랜치·덮이는 커밋을 사용자에게 설명하고 승인을 받는다.',
    match: ({ git, code, raw }) => {
      if (git?.sub !== 'push') return false;
      if (hasFlag(git.args, '--force', '--force-with-lease', '--force-if-includes') || hasShortFlag(git.args, 'f')) return true;
      // refspec 앞의 `+` 는 그 ref 를 강제로 덮는다. 값은 원문에서 읽어 따옴표 친 `"+main"` 도 잡고, 값을 받는 옵션의 값(`-o "+x"`)은 refspec 이 아니다.
      const valued = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
      const { args } = gitWords(code, raw);
      return args.some((word, index) => !word.code.startsWith('-') && !valued.has(args[index - 1]?.code) && word.value.startsWith('+'));
    },
  },
  {
    id: 'git-discard-worktree', decision: 'ask',
    why: '작업 트리·브랜치를 되돌릴 수 없게 지운다 — 같은 워킹트리를 쓰는 다른 에이전트·사용자의 WIP 가 함께 사라진다(AGENTS 공유 워킹트리).',
    fix: '지울 대상을 git status·git diff 로 확인해 사용자에게 보이고 승인을 받는다. 자기 변경만 되돌리려면 경로를 지정한다. 병합한 브랜치는 끝 커밋이 원격 추적 ref 에 남아 있을 때(git fetch --prune 전) -D 로 지우면 묻지 않는다. 작업 트리 디렉터리(git worktree remove)는 그 삭제의 승인을 따로 받는다.',
    match: ({ git, cwd, code, raw }) => {
      if (!git) return false;
      const { sub, args } = git;
      if (sub === 'reset') return hasFlag(args, '--hard');
      if (sub === 'clean') return hasFlag(args, '--force') || hasShortFlag(args, 'f');
      // 강제 전환은 로컬 변경을 버린다(checkout -f·switch -f·--discard-changes).
      if ((sub === 'checkout' || sub === 'switch') && (hasFlag(args, '--force', '--discard-changes') || hasShortFlag(args, 'f'))) return true;
      // `.` 말고도 `:/`·`*`·`..`·`./*`·`:(top)` 같은 작업 트리 전체 경로(따옴표 친 형태 포함)가 있다. `frontend/` 같은 디렉터리는 전체가 아니다.
      if (sub === 'checkout') return namesWholeTree(code, raw, new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file']));
      if (sub === 'restore') {
        return namesWholeTree(code, raw, new Set(['-s', '--source', '--conflict', '--pathspec-from-file']))
          && !(hasFlag(args, '--staged', '-S') && !hasFlag(args, '--worktree', '-W'));
      }
      // 병합한 작업 브랜치의 로컬 정리는 AGENTS 상시 승인 범위다 — 끝 커밋이 원격에 있으면 묻지 않는다(DEC-OPS-387).
      if (sub === 'branch') {
        const forced = args.includes('-D')
          || ((hasFlag(args, '--delete') || hasShortFlag(args, 'd')) && (hasFlag(args, '--force') || hasShortFlag(args, 'f')));
        // 다른 저장소를 고르는 호출은 cwd 판정이 대상과 다를 수 있으니 면제하지 않는다(2026-10-27 독립 검토).
        return forced && (selectsOtherRepository(code, raw) || !branchTipsPushed(args, cwd));
      }
      if (sub === 'stash') return ['drop', 'clear'].includes(args[0]);
      // 작업 트리 디렉터리와 그 안의 미추적 산출물 삭제는 브랜치 삭제와 별개로 사용자 승인이 필요하다(AGENTS 공유 워킹트리와 Git, SOP §6.6).
      if (sub === 'worktree') return args[0] === 'remove';
      return false;
    },
  },
  {
    id: 'worktree-recursive-delete', decision: 'ask',
    why: '작업 트리 디렉터리를 재귀로 지운다 — 안의 node_modules 같은 링크(junction)를 먼저 끊지 않으면 링크 너머 원본 checkout 의 파일까지 지울 수 있고, 다른 도구(Codex 등)가 쓰는 작업 트리는 프로세스 목록에 드러나지 않는다(2026-10-25).',
    fix: '링크(junction)를 먼저 끊고 그 작업 트리가 직접 만든 것인지 확인한 뒤 사용자 승인을 받는다(SOP §6.6). 저장소 안의 build/·임시 디렉터리 삭제는 묻지 않는다.',
    match: ({ code, raw, cwd, root, cwdUnknown }) => {
      const targets = recursiveDeleteTargets(code, raw);
      if (!targets.length) return false;
      const layout = worktreeLayout([...new Set([cwd, root])]);
      // 변수·명령 치환·`cd -` 로 옮긴 뒤에는 cwd 를 모른다 — 상대 대상은 이름으로 보수적으로 판정한다(2026-10-29 교차 검토).
      return targets.some((value) => deletesWorktree(deleteTargetPath(value, cwd), layout)
        || (cwdUnknown && mayDeleteWorktreeFromUnknownCwd(value, layout)));
    },
  },
  {
    id: 'git-commit-without-only', decision: 'deny',
    why: '공유 워킹트리에서 index 전체를 커밋하면 다른 작업의 변경이 섞인다(AGENTS 공유 워킹트리와 Git).',
    fix: '자기 경로만 git commit --only -m "…" -- <paths> 로 커밋한다(-m 은 -- 앞에 둔다). `.`·`:/` 같은 작업 트리 전체 경로와 -a 는 쓰지 않는다. 병합·cherry-pick·revert·rebase 가 충돌로 멈춘 동안의 커밋은 그대로 된다(git 이 그때 부분 커밋을 거부한다).',
    match: ({ git, cwd, raw, code }) => {
      if (git?.sub !== 'commit' || hasFlag(git.args, '--dry-run') || sequencerInProgress(cwd)) return false;
      if (!hasFlag(git.args, '--only') && !hasShortFlag(git.args, 'o')) return true;
      // `--only` 여도 경로가 작업 트리 전체(`.`·`:/`·`..`·`:(top)` 등)이거나 -a 를 함께 주면 다른 작업의 변경이 모두 들어간다.
      if (hasFlag(git.args, '--all') || hasShortFlag(git.args, 'a')) return true;
      // 경로는 원문 값으로 읽고(`":/"`·`.\`), `--` 구분자와 옵션은 가린 판으로 가린다 — 메시지 `-m "--"` 나 주석 `# .` 를 경로로 읽지 않는다.
      const valued = new Set(['-m', '-F', '-C', '-c', '-t', '--author', '--date', '--fixup', '--squash', '--template', '--file', '--message']);
      const { args } = gitWords(code, raw);
      const dashes = args.findIndex((word) => word.code === '--');
      const paths = dashes >= 0
        ? args.slice(dashes + 1)
        : args.filter((word, index) => !word.code.startsWith('-') && !valued.has(args[index - 1]?.code));
      return paths.some((word) => isWholeTreePathspec(word.value));
    },
  },
  {
    id: 'powershell-herestring-commit', decision: 'deny',
    why: 'PowerShell here-string 을 git commit -F - 의 stdin 으로 넘기면 전달되지 않아 커밋이 조용히 무산되고, 뒤의 push 는 "Everything up-to-date" 로 성공처럼 보인다(2026-08-19).',
    fix: '메시지를 파일로 써서 git commit -F <파일> 로 넘기거나 Bash 의 heredoc 을 쓴다. 커밋 뒤 git log --oneline -1 로 확인한다.',
    match: ({ git, command }) => git?.sub === 'commit' && /@['"]\s*\r?\n/.test(command)
      && (git.args.includes('-F') ? git.args[git.args.indexOf('-F') + 1] === '-' : hasFlag(git.args, '--file') && /--file(=|\s+)-(\s|$)/.test(command)),
  },
  {
    id: 'jq-not-installed', decision: 'deny',
    why: '이 PC 에는 jq 가 없다 — `gh … --json | jq` 감시는 오류 없이 빈 출력으로 계속 돌아 "아직 대기 중"과 "감시가 죽음"을 구분하지 못한다(2026-09-04).',
    fix: 'PR CI 대기는 node scripts/pr-checks-wait.mjs --pr <번호> 를 백그라운드로 실행한다. 그 밖의 JSON 은 gh 의 --jq 나 node -e 로 읽는다.',
    // 명령 자리만 본다 — 파이프 뒤는 조각 나누기, `$( … )` 안은 재귀 판정이 명령 자리로 만든다. bash 의 백틱 치환은 PowerShell 의
    // 이스케이프 문자와 겹쳐 일반 재귀로 읽지 않고 jq 에 한해 백틱 바로 뒤의 jq 를 본다.
    match: ({ code }) => {
      const words = tokens(code);
      const head = /(^|[\\/])jq(\.exe)?$/i.test(words[commandAt(words)] ?? '');
      return (head || /`\s*(?:\S*[\\/])?jq(?:\.exe)?(?=[\s`]|$)/i.test(code)) && !onPath('jq');
    },
  },
  {
    id: 'gh-pr-checks-watch', decision: 'deny',
    why: '`gh pr checks --watch` 는 등록된 체크에 pending 이 없으면 끝나고 head SHA 를 고정하지 않는다 — required 집계 체크는 소스 잡 뒤에야 등록돼 정착 전에 통과로 끝날 수 있다(2026-09-24 PR #735).',
    fix: 'node scripts/pr-checks-wait.mjs --pr <번호> --sha <커밋> 을 백그라운드로 실행하고 종료 코드로 판정한다. 한 번 보는 것은 gh pr checks <번호> --required.',
    // 명령 자리의 gh 만 본다 — 문자열·검색어 속 문구는 명령이 아니다. 셸 래퍼·명령 치환 안은 재귀 판정이 명령 자리로 만든다.
    // 따옴표 친 실행 파일 경로(`& "C:\…\gh.exe"`)와 하위 명령 앞·사이의 저장소 옵션(`gh -R o/r pr checks`)도 같은 호출이고,
    // 거짓 값을 준 `--watch=false` 는 감시하지 않는다(2026-10-29 독립 검토).
    match: ({ code, raw }) => {
      const gh = ghInvocation(code, raw);
      return gh?.subcommands.join(' ') === 'pr checks' && requestsWatch(gh.args);
    },
  },
  {
    id: 'flyway-seed-dev', decision: 'deny',
    why: 'db/seed-dev 는 알려진 개발 자격(TEST1 비밀번호 1)과 가짜 감사 로그라 dev·e2e 일회용 DB 에만 넣는다. 공유 DB 이력에는 없어 넣으면 처음 적용된다.',
    fix: 'Flyway 위치는 db/migration 하나만 준다(docs/04-operations/shared-oci-migration-apply-log.md 절차).',
    match: ({ raw, code }) => /\bflyway\b/i.test(code) && /seed-dev/.test(raw) && /\b(migrate|repair|baseline)\b/i.test(code),
  },
  {
    id: 'env-file-read', decision: 'deny',
    // 셸 명령만 본다 — Claude 의 Read 도구·Antigravity 의 view_file 은 셸이 아니고, 인터프리터 스크립트(`node -e "…readFileSync('.env')…"`)·
    // `find -exec`·`xargs` 같은 간접 호출·변수에 담은 경로도 읽지 못한다. 판정하지 못하면 통과하는 보조 장치다(병합 권위가 아니다).
    why: 'dotenv 파일(.env·.env.local 등)에는 DB 접속·SMS 키 같은 실제 비밀 값이 있다 — 셸로 내용을 출력하면 대화 기록·로그에 값이 남는다(AGENTS 안전과 외부 경계). 지금까지 이 금지는 Claude 자동 모드 분류기만 막아 Codex·Antigravity 에서는 글로만 지켜졌다. `docker compose config` 도 .env 를 기본으로 읽어 보간한 값을 출력한다.',
    fix: '값을 출력하지 않고 쓴다 — 명령에 넘길 때는 node --env-file=.env …(DB 조회는 DB_NAME=egovdb node --env-file=.env .agent/scripts/db-bridge.js "SELECT …"), 키가 정해졌는지는 node --env-file=.env -e "console.log(Boolean(process.env.X))" 나 grep -q \'^X=\' .env, 키 이름·형식은 .env.example 에서 본다. compose 는 docker compose config --quiet(검증)·--services(이름)를 쓴다.',
    match: ({ code, raw }) => readsDotenv(code, raw),
  },
  {
    id: 'openapi-relative-export-path', decision: 'deny',
    why: 'test JVM 의 작업 디렉터리는 api-server/ 라 상대 경로를 주면 루트 api-docs.json 은 그대로이고 api-server/api-docs.json 이 새로 생긴다(2026-09-08).',
    fix: '-Dopenapi.export.path 에 저장소 루트 기준 절대 경로를 준다.',
    // gradlew 를 부르는 조각에서만 본다 — 다른 에이전트에게 준 프롬프트 속 플래그를 명령으로 읽지 않는다. 값은 원문 단어에서
    // 따옴표를 벗겨 읽어 PowerShell 의 `"-Dopenapi.export.path=…"` 형태도 잡는다.
    match: ({ raw, code }) => {
      if (!/gradlew/i.test(code)) return false;
      return tokens(raw).map(unquote).some((word) => {
        const value = /^-Dopenapi\.export\.path=(.*)$/.exec(word)?.[1];
        return value !== undefined && !/^([A-Za-z]:[\\/]|\/)/.test(unquote(value));
      });
    },
  },
  {
    id: 'tagged-test-on-default-task', decision: 'deny',
    why: '@Tag("governance-harness")·@Tag("schema-validation")·@Tag("vendor-conformance") 시험은 기본 test 태스크에서 빠진다 — 그 태스크에 --tests 로 걸면 0건이 돌고도 BUILD SUCCESSFUL 이다(2026-09-05).',
    fix: '하네스 시험은 :api-server:harnessTest --tests, 스키마 시험은 :api-server:schemaValidationTest --tests 로 돌린다(한 호출에 함께 걸 수 있다). 벤더 카탈로그 시험은 벤더 DB 와 스냅숏이 있어야 하므로 벤더 생성물에서 npm run verify:vendor-schema 로 돌린다.',
    match: ({ raw, code, cwd }) => {
      if (!/gradlew/i.test(code) || !/--tests/.test(code)) return false;
      // excludeTags 는 api-server 의 test 태스크에만 있다 — 그 태스크와 그것을 포함하는 루트 집계 `test` 만 본다.
      // `:business-core:test --tests "*Authorization*"` 처럼 다른 모듈의 test 는 태그 시험과 이름이 겹쳐도 통과한다.
      const filters = gradleTestFilters(raw).filter(({ task }) => DEFAULT_TEST_TASKS.has(task));
      if (!filters.length) return false;
      const tagged = taggedClasses(cwd);
      return filters.some(({ filter }) => namesTaggedClass(filter, tagged));
    },
  },
  {
    id: 'worktree-name-collides-with-e2e', decision: 'deny',
    // `setup` 프로젝트 매처는 `/.*\.setup\.ts/` 라 디렉터리 이름으로는 걸리지 않는다 — 디렉터리에 걸리는 셋만 본다.
    why: 'Playwright 매처(`contracts/…spec.ts`·`(journeys|quality)/…spec.ts`)와 E2E 선별 계획기가 spec 의 절대 경로에 정규식을 적용해, 경로의 디렉터리 이름이 quality·journeys·contracts 로 끝나면 소유가 모호하다고 붉다(2026-10-19).',
    fix: '작업 트리는 D:\\wt-<짧은 이름> 으로 두되 그 셋으로 끝나는 디렉터리 이름을 쓰지 않는다(SOP §6.6).',
    // main 과 같은 판정이다 — 새 작업 트리 규칙의 따옴표 해석을 쓰면 `O\'Brien/contracts` 처럼 기존에 막던 경로를 놓쳤다(최종 재검토).
    match: ({ git, raw }) => {
      if (git?.sub !== 'worktree' || git.args[0] !== 'add') return false;
      const words = tokens(raw);
      const at = words.findIndex((word) => word === 'add');
      let path = null;
      for (let index = at + 1; index < words.length; index += 1) {
        if (WORKTREE_ADD_VALUE_OPTIONS.has(words[index])) { index += 1; continue; }
        if (words[index].startsWith('-')) continue;
        path = unquote(words[index]);
        break;
      }
      return collidesWithE2e(path);
    },
  },
  {
    id: 'git-worktree-add', decision: 'ask',
    why: '도구마다 고정 작업 트리 하나가 기본이고 임시 트리는 예외다(SOP §6.6, DEC-OPS-414). 2026-11-06~11-10 Codex 한 세션이 고정 트리가 비어 있는데도 임시 트리 셋을 차례로 만들었고, 일이 끝난 뒤에도 남아 사용자가 몰랐다 — 그중 하나는 병합 뒤에도 미리보기 실행기가 그 코드를 불러 쓰고 있었다.',
    fix: '고정 트리가 유휴이면 그곳에서 작업 브랜치로 시작한다. 고정 트리가 다른 세션에 쓰이거나 사용 여부가 불명확할 때, 또는 실행 중 검증의 입력을 지켜야 할 때만 이유를 사용자에게 설명하고 승인을 받아 임시 트리를 만들고, 완료 보고에서 그 트리를 지울지 묻는다. 고정 트리를 처음 만들 때도 묻는다(SOP §6.6).',
    // 경로로 고정 트리를 가려 주지 않는다 — 경로 해석(`-C` 누적·셸 이스케이프·변수)은 셸마다 달라 예외가 빈틈이 됐고(Codex 54·55차),
    // 고정 트리를 처음 만드는 일은 도구마다 한 번뿐이다. Codex 실행 규칙도 경로를 가리지 못하므로 세 도구가 똑같이 묻는다.
    codexPrompt: ['git', 'worktree', 'add'],
    codexJustification: '작업 트리를 더하려면 사용자 승인을 받는다 — 도구마다 고정 트리 하나가 기본이고 임시 트리는 예외이며, 고정 트리를 처음 만들 때도 묻는다(SOP §6.6, DEC-OPS-414).',
    // 셸 없는 argv 배열은 칸 구조로만 판정한다(applyArgvRules).
    match: ({ code, raw, view, start }) => worktreeAddArgs(code, raw, view, start) !== null || textualWorktreeAdd(code, raw, view, start),
  },
  {
    id: 'gitleaks-worktree-mount', decision: 'deny',
    why: '작업 트리의 .git 은 원본을 가리키는 파일이라 그 경로만 마운트한 gitleaks 는 0바이트를 읽고 "no leaks" 를 낸다(2026-09-26).',
    fix: '원본 저장소 경로를 마운트하고 같은 --log-opts 로 검사하거나 git archive 로 꺼낸 파일을 검사한다. 출력의 scanned 바이트가 0 이 아닌지 본다.',
    match: ({ raw, code, cwd }) => {
      if (!/gitleaks/i.test(code) || !/\bdocker\b/.test(code)) return false;
      const mounts = [...raw.matchAll(/(?:-v|--volume)(?:\s+|=)("[^"]+"|'[^']+'|\S+)/g)].map((match) => unquote(match[1]));
      return mounts.some((mount) => {
        const source = expandWorkingDir(mount, cwd).replace(/:[\\/][^:]*(?::[a-z]+)?$/i, '')
          .replace(/^\/([A-Za-z])\//, process.platform === 'win32' ? '$1:/' : '/$1/');
        const dir = isAbsolute(source) || /^[A-Za-z]:/.test(source) ? source : resolve(cwd, source);
        try { return statSync(join(dir, '.git')).isFile(); } catch { return false; }
      });
    },
  },
  {
    id: 'heavy-run-unqueued', decision: 'deny',
    why: '전체 시험(Gradle 시험 태스크·전체 Vitest·운영 계약·Playwright)은 한 기계에서 하나씩 돈다(SOP §6.3) — 대기열 밖에서 돌리면 다른 세션의 pre-push·검증과 겹쳐 양쪽 모두 그 커밋의 증거가 되지 않는다(DEC-OPS-413).',
    fix: '`node scripts/heavy-run-queue.mjs run --kind <종류> -- <같은 명령>` 으로 감싸 차례를 기다린다(`npm run verify*`·`base:verify`·`base:generate-source`·`project:menus:refresh` 는 스스로 줄을 선다). 영향 시험만 볼 거면 대상을 좁힌다 — `--tests <클래스>`, `vitest run <파일>`, `node --test <파일>`.',
    // 명령 자리는 commandAt 으로 찾는다 — 환경 대입·셸 예약어·PowerShell 호출 연산자(`& node …`·`&"…\node.exe" …`)를 건너뛴다(Codex 43 지적 4).
    match: ({ code, raw, cwd }) => {
      const words = alignedWords(code, raw);
      const at = commandAt(words.map((word) => word.code));
      return heavyRunKind(words.slice(at).map((word) => unquote(word.text.replace(/^&/, ''))), { cwd }) !== null;
    },
  },
  {
    id: 'heavy-run-queue-bypass', decision: 'ask',
    why: '`EGOV_HEAVY_RUN_QUEUE=off` 는 무거운 검증 대기열을 건너뛰고, `confirm-idle` 은 앞 실행이 끝났는지 알 수 없는 상태를 확인했다는 뜻이다 — 둘 다 다른 세션의 실행과 겹칠 수 있다(DEC-OPS-413).',
    fix: '`node scripts/heavy-run-queue.mjs status` 로 무엇이 막는지 본다. `confirm-idle` 은 SOP §6.3 의 조건(앞 실행 pid 종료, Gradle 데몬·GradleWrapperMain·vitest·playwright·시험 컨테이너 없음)을 모두 직접 확인했을 때만 실행하고 근거를 완료 보고에 남긴다. 하나라도 확인하지 못했거나 대기열을 끄려면 사용자에게 알린 뒤 지시를 받는다.',
    // 실제 대입·호출 자리의 단어 값을 본다 — 따옴표 친 경로(`node "scripts/heavy-run-queue.mjs" confirm-idle`)도 잡고, 커밋 메시지 속 문구는
    // 대입이나 호출이 아니므로 통과한다(Codex 43 지적 5).
    match: ({ code, raw }) => bypassesHeavyRunQueue(code, raw),
  },
  {
    id: 'guard-canary', decision: 'deny',
    why: '가드가 살아 있는지 보는 무해한 확인 명령이다 — 가드는 판정하지 못하면 조용히 통과하므로(fail-open) 어댑터가 끊긴 것을 평소 명령으로는 알 수 없다.',
    fix: '막혔으면 이 도구의 어댑터가 동작한다. 통과해 AGENT_GUARD_CANARY 가 출력되면 어댑터가 끊긴 것이니 그 도구의 훅 설정(AGENTS.md 도구별 진입점)을 확인한다.',
    match: ({ raw }) => raw.trim() === 'echo AGENT_GUARD_CANARY',
  },
]);

/** 오류의 이름만 고른다. 이름이 식별자 꼴이 아니면(명령 문구를 이름에 넣은 오류 등) 종류만 남긴다. */
function errorName(error) {
  const name = error?.name;
  return typeof name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : typeof error;
}

/**
 * 판정 실패를 stderr 에 한 줄로 남긴다 — 고정 식별자(규칙 id·단계 이름)와 오류 이름만 쓴다. 명령 원문·인자·오류 메시지는 비밀이 섞일 수 있어
 * 쓰지 않는다. 판정은 그대로 fail-open 이다(DEC-OPS-386 ②). 같은 식별자는 한 번만 알린다.
 */
function reportFailure(where, error, reported) {
  if (reported?.has(where)) return;
  reported?.add(where);
  try { process.stderr.write(`[agent-guard] ${where} 판정 실패(${errorName(error)}) — 막지 않고 통과한다(fail-open)\n`); } catch { /* 진단을 못 써도 판정 흐름은 그대로다 */ }
}

/** 셸 래퍼·명령 치환을 따라 들어가는 깊이 상한 — 비정상 입력이 판정 시간을 늘리지 않게 한다. */
const MAX_NESTING = 4;

/** 정규화를 보태는 단계는 실패해도 기본 판정을 지우지 않도록 따로 감싼다. */
function guarded(state, where, action) {
  try { action(); } catch (error) { reportFailure(where, error, state.reported); }
}

/**
 * 명령 텍스트 하나를 판정해 state.hits 에 걸린 규칙을 더한다. 원문 조각을 그대로 본 뒤, 줄 이음을 합친 판을 한 번 더 본다 —
 * 합친 판만 보면 PowerShell 에서 줄 끝 `\` 로 끝나는 경로(`cd D:\x\`) 뒤의 다음 명령을 놓친다.
 */
function inspect(command, cwd, depth, state, cwdUnknown = false) {
  const raw = withoutHeredocBodies(command);
  inspectView(raw, command, cwd, depth, state, cwdUnknown);
  guarded(state, 'line-continuation', () => {
    const joined = joinContinuations(raw);
    if (joined !== raw) inspectView(joined, command, cwd, depth, state, cwdUnknown);
  });
}

/** 디렉터리를 옮기는 명령(`cd`·`chdir`·`Set-Location`·`sl`, 스택을 쓰는 `pushd`·`Push-Location` 과 `popd`·`Pop-Location`). */
const CHANGES_DIRECTORY = /^(cd|chdir|set-location|sl|pushd|push-location|popd|pop-location)$/i;

/**
 * 디렉터리를 옮기는 조각 뒤의 작업 디렉터리. 대상이 변수·명령 치환·`~`(`cd $dir`·`cd "$(…)"`)이거나 `cd -`·인자 없는 `cd`·빈 스택의
 * `popd` 처럼 정할 수 없으면 unknown 이다. here 는 종전처럼 원문을 이어 붙인 값으로 두어 다른 규칙의 판정을 바꾸지 않는다.
 */
function changeDirectory(words, at, { here, unknown }, stack) {
  const verb = words[at].value.toLowerCase();
  if (verb === 'popd' || verb === 'pop-location') return stack.pop() ?? { here, unknown: true };
  const args = words.slice(at + 1);
  const operand = args.find((word) => !word.code.startsWith('-'));
  if (verb === 'pushd' || verb === 'push-location') stack.push({ here, unknown });
  if (!operand || args.some((word) => ['-', '+'].includes(word.value))) return { here, unknown: true };
  const target = fromMsysPath(expandWorkingDir(operand.value, here));
  const next = resolve(here, target);
  if (/[$%`]|^~/.test(target)) return { here: next, unknown: true };
  // 절대 경로로 옮기면 다시 알게 된다. 상대 경로는 모르는 곳에서 옮기면 여전히 모른다.
  return { here: next, unknown: isAbsolute(target) || /^[A-Za-z]:/.test(target) ? false : unknown };
}

function inspectView(view, command, cwd, depth, state, cwdUnknown = false) {
  let location = { here: cwd, unknown: cwdUnknown };
  const stack = [];
  // 명령 치환은 그 자리 앞에서 끝난 조각들의 cd 만 반영해 판정한다 — 같은 조각의 cd(`cd "$(…)"`)는 치환을 먼저 실행한 뒤 옮기고,
  // 뒤의 cd 는 아직 일어나지 않았다(2026-10-29 교차 검토: `cd ..; Write-Output $(Remove-Item -Recurse wt-x)` 를 처음 cwd 로 읽었다).
  const moves = [];
  let substitutions = [];
  guarded(state, 'command-substitution', () => { substitutions = substitutionSpans(view); });
  for (const part of splitSegments(view)) {
    // `cd <dir> && …`·`git -C <dir> …` 이 가리키는 디렉터리에서 판정한다(병합 중 여부·작업 트리 판정).
    const words = alignedWords(part.code, part.raw);
    const at = commandAt(words.map((word) => word.code));
    if (CHANGES_DIRECTORY.test(words[at]?.value ?? '')) {
      // 치환 안의 cd 는 그 하위 셸만 옮긴다 — 바깥 조각의 cwd 는 그대로이고, 안쪽은 재귀 판정이 따로 따라간다.
      if (substitutions.some((span) => part.start > span.start && part.start < span.end)) continue;
      location = changeDirectory(words, at, location, stack);
      moves.push({ end: part.end, ...location });
      continue;
    }
    const { here } = location;
    const git = gitInvocation(part.code);
    const gitDir = git?.dir ? /\s-C\s+("[^"]+"|'[^']+'|\S+)/.exec(part.raw)?.[1] : null;
    const context = { command, view, start: part.start, raw: part.raw, code: part.code, git, cwd: gitDir ? resolve(here, unquote(gitDir)) : here, root: state.root,
      cwdUnknown: location.unknown };
    for (const rule of state.rules) {
      if (state.hits.some((hit) => hit.id === rule.id)) continue;
      let matched = false;
      try { matched = Boolean(rule.match(context)); } catch (error) { reportFailure(rule.id, error, state.reported); }
      if (matched) state.hits.push(rule);
    }
    // 명시적 셸 래퍼(`bash -c '…'`·`pwsh -Command "…"`·`cmd /c …`)가 실행하는 스크립트도 같은 규칙으로 판정한다.
    if (depth < MAX_NESTING) {
      guarded(state, 'shell-wrapper', () => {
        const script = wrappedScript(part.code, part.raw);
        if (script?.trim()) inspect(script, here, depth + 1, state, location.unknown);
      });
    }
  }
  // 명령 치환 `$( … )` 의 안쪽은 셸이 먼저 실행한다 — 조각 경계(`;`)를 넘는 치환도 있어 조각이 아니라 텍스트 전체에서 찾는다.
  if (depth < MAX_NESTING) {
    guarded(state, 'command-substitution', () => {
      for (const span of substitutions) {
        if (!span.text.trim()) continue;
        const before = moves.filter((move) => move.end <= span.start).at(-1) ?? { here: cwd, unknown: cwdUnknown };
        inspect(span.text, before.here, depth + 1, state, before.unknown);
      }
    });
  }
}

/**
 * 명령 하나를 판정한다. 걸린 규칙이 없으면 null, 있으면 가장 강한 판정(deny > ask)과 사유들.
 * `rules` 는 시험이 던지는 규칙을 끼워 넣을 때만 준다.
 */
export function evaluate(command, { cwd = process.cwd(), rules = RULES, gitRunner = defaultGitRunner } = {}) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const state = { rules, root: cwd, hits: [], reported: new Set() };
  const previousRunner = activeGitRunner;
  activeGitRunner = gitRunner;
  try {
    inspect(command, cwd, 0, state);
  } finally {
    activeGitRunner = previousRunner;
  }
  const { hits } = state;
  if (!hits.length) return null;
  return {
    decision: hits.some((hit) => hit.decision === 'deny') ? 'deny' : 'ask',
    rules: hits.map((hit) => hit.id),
    reason: hits.map((hit) => `[agent-guard:${hit.id}] ${hit.why} → ${hit.fix}`).join('\n'),
  };
}

/**
 * 각 도구의 PreToolUse 입력에서 명령 문자열과 작업 디렉터리를 꺼낸다. 셸 명령이 아니면 null. 셸 없는 argv 배열은 칸 그대로 `argv` 로도 준다 —
 * 문자열은 main 과 같이 칸을 공백으로 이어(다른 규칙의 판정을 바꾸지 않는다, Codex 59차) 만들고, 칸 경계가 필요한 판정은 argv 로 한다.
 */
export function readHookInput(agent, input) {
  if (agent === 'antigravity') {
    const args = input?.toolCall?.args ?? {};
    const command = args.CommandLine ?? args.commandLine ?? args.command;
    return typeof command === 'string' ? { command, cwd: args.Cwd ?? args.cwd ?? input.workspacePaths?.[0] ?? process.cwd() } : null;
  }
  const raw = input?.tool_input?.command ?? input?.tool_input?.cmd;
  // Codex 의 apply_patch 는 셸 명령이 아니라 파일 편집이다 — 본문의 `git commit …` 같은 줄을 명령으로 읽지 않는다.
  if (Array.isArray(raw) && /(^|[\\/])apply_patch(\.exe)?$/i.test(raw[0] ?? '')) return null;
  // Codex 는 명령을 셸 래퍼 배열(["powershell.exe","-Command","…"]·["bash","-lc","…"])로 넘긴다 — 셸에 넘긴 스크립트를 판정한다.
  // main 처럼 끝에서 둘째 칸의 플래그도 받고, 첫 피연산자 앞의 플래그면 스크립트 뒤에 칸이 더 있어도 래퍼다: PowerShell·cmd 는 남은 칸을
  // 이어 한 명령으로 돌리고, bash 계열은 다음 한 칸만 스크립트다. 스크립트 파일(`bash x.sh -c …`) 뒤의 칸은 그 스크립트의 인자다(Codex 60차).
  // 셸 목록은 셸 래퍼 재귀(SHELL_WRAPPER)와 같다 — dash 를 빼면 셸 없는 argv 로 잘못 분류된다(최종 검토).
  const shell = Array.isArray(raw) ? SHELL_WRAPPER.exec(raw[0] ?? '')?.[1]?.toLowerCase() ?? null : null;
  const shellFlag = /^(-Command|-c|-lc|\/c)$/i;
  // 옵션 접두사는 셸마다 다르다 — bash 계열의 `/…` 는 스크립트 경로다(Codex 61차).
  const optionPrefix = shell === 'cmd' ? /^\// : ['bash', 'sh', 'zsh', 'dash'].includes(shell) ? /^[-+]/ : /^-/;
  let flagAt = -1;
  for (let index = 1; shell && index < raw.length; index += 1) {
    if (shellFlag.test(raw[index])) { flagAt = index; break; }
    if (!optionPrefix.test(raw[index] ?? '')) break;
  }
  const script = flagAt > 0 && flagAt + 1 < raw.length
    ? (['bash', 'sh', 'zsh', 'dash'].includes(shell) ? raw[flagAt + 1] : raw.slice(flagAt + 1).join(' '))
    : shell && raw.length >= 3 && shellFlag.test(raw.at(-2)) ? raw.at(-1) : null;
  const command = Array.isArray(raw) ? (script ?? raw.join(' ')) : raw;
  if (typeof command !== 'string') return null;
  // 첫 칸이 셸이면 래퍼를 풀지 못했어도 셸 없는 argv 가 아니다 — 이은 문자열의 판정(셸 래퍼 재귀)을 그대로 둔다(Codex 61차).
  return Array.isArray(raw) && !shell ? { command, cwd: input.cwd ?? process.cwd(), argv: raw } : { command, cwd: input.cwd ?? process.cwd() };
}

/**
 * 셸 없는 argv 배열이면 작업 트리 두 규칙(`git-worktree-add`·`worktree-name-collides-with-e2e`)은 칸 구조로만 판정한다 — 공백으로 이은
 * 문자열에서는 메시지 칸의 `{ git worktree add … }`·경로 칸의 아포스트로피가 판정을 흔든다(Codex 56·58·59·60차). 다른 규칙은 그 문자열의
 * 판정을 그대로 둔다. argv 가 없으면 판정을 바꾸지 않는다.
 */
export function applyArgvRules(verdict, argv, rules = RULES) {
  // 칸 구조 판정은 argv 자체가 git 호출일 때만 한다 — 다른 실행 파일(env·알 수 없는 셸)은 이은 문자열의 판정을 그대로 둔다(최종 검토).
  if (!Array.isArray(argv) || !isGitExecutable(argv[0])) return verdict;
  const structural = new Map([
    ['git-worktree-add', argvWorktreeAdd(argv)],
    ['worktree-name-collides-with-e2e', collidesWithE2e(argvWorktreeAddPath(argv))],
  ]);
  const ids = [...(verdict?.rules ?? []).filter((id) => !structural.has(id)), ...[...structural].filter(([, hit]) => hit).map(([id]) => id)];
  const hits = ids.map((id) => rules.find((candidate) => candidate.id === id)).filter(Boolean);
  if (!hits.length) return null;
  return {
    decision: hits.some((hit) => hit.decision === 'deny') ? 'deny' : 'ask',
    rules: hits.map((hit) => hit.id),
    reason: hits.map((hit) => `[agent-guard:${hit.id}] ${hit.why} → ${hit.fix}`).join('\n'),
  };
}

/** Codex 가 시작할 때 읽는 저장소 실행 규칙(프로젝트 `.codex/` 층을 신뢰해야 읽는다 — 이 가드 훅이 도는 조건과 같다). */
export const CODEX_RULES_PATH = '.codex/rules/agent-guard.rules';

/** 규칙 표의 `codexPrompt` 에서 Codex 실행 규칙 파일 내용을 만든다. 시험이 저장소의 파일과 대조한다. */
export function renderCodexRules(rules = RULES) {
  const header = [
    '# 실행 전 가드(scripts/agent-guard.mjs)의 묻기 규칙 가운데 Codex 가 승인 창으로 대신 묻는 것(DEC-OPS-414).',
    '# Codex 훅은 묻기를 지원하지 않는다 — 가드는 Codex 가 아래 앞부분으로 확실히 풀어 보는 명령만, 그리고 Codex 가 이 파일이 바뀐 뒤에 시작했을 때만 넘긴다.',
    '# 그 밖은 막고 사용자 실행을 안내한다. 직접 고치지 않는다: 정본은 가드 규칙 표의 codexPrompt 이고 시험이 이 파일과 대조한다. 바뀌면 Codex 를 다시 시작한다.',
  ];
  const entries = rules.filter((rule) => rule.decision === 'ask' && rule.codexPrompt).map((rule) => [
    'prefix_rule(',
    `    pattern = [${rule.codexPrompt.map((word) => JSON.stringify(word)).join(', ')}],`,
    '    decision = "prompt",',
    `    justification = ${JSON.stringify(`[agent-guard:${rule.id}] ${rule.codexJustification ?? rule.fix}`)},`,
    ')',
  ].join('\n'));
  return `${[...header, '', ...entries].join('\n')}\n`;
}

/**
 * Codex 0.162.1 이 PowerShell 스크립트를 argv 로 풀 때 확실히 받는 맨 단어(codex-rs/shell-command/src/command_safety/powershell_tree_sitter.rs
 * 의 lower_command_text·reject_unsupported_bare_word 보다 좁게 잡는다): 따옴표·변수·`@`·괄호·구분자 없음, 숫자로 시작하지 않음, `-x:값` 아님.
 */
function codexBareWord(word) {
  return /^[A-Za-z_./\\-][\w.:/\\=+-]*$/u.test(word) && !(word.startsWith('-') && !word.startsWith('--') && word.includes(':'));
}

/** Codex 0.162.1 이 PowerShell 래퍼를 풀 때 `-Command`/`-c` 앞에 받는 옵션(codex-rs/shell-command/src/powershell.rs 의 POWERSHELL_FLAGS). */
const CODEX_POWERSHELL_FLAGS = new Set(['-nologo', '-noprofile']);
const CODEX_POWERSHELL = /^(?:.*[\\/])?(?:powershell(?:\.exe)?|pwsh)$/iu;

/**
 * Codex 가 실행 규칙에 맞춰 볼 argv — 확실히 알 수 있을 때만 준다. 셸 없이 바로 실행하는 argv 는 그대로이고, Windows 에서 Codex 가 푸는
 * PowerShell 래퍼(`-NoLogo`·`-NoProfile` 뒤 `-Command`/`-c` 와 스크립트 하나로 끝나는 것)나 문자열 명령(code mode 의 cmd — Windows 에서
 * PowerShell 로 돈다, 2026-11-11 실측)은 그 안이 맨 단어만으로 된 명령 하나일 때만 단어로 푼다. 그 밖(cmd /c·다른 옵션·여러 명령·Windows 밖의
 * 셸 스크립트)은 null 이다.
 */
export function codexPolicyArgv(toolInput, platform = process.platform) {
  const command = toolInput?.command ?? toolInput?.cmd;
  const script = (text) => {
    if (platform !== 'win32' || typeof text !== 'string' || /[\r\n\t]/u.test(text)) return null;
    const words = text.trim().split(/ +/u);
    return words.length && words.every(codexBareWord) ? words : null;
  };
  if (typeof command === 'string') return script(command);
  if (!Array.isArray(command) || !command.length || !command.every((part) => typeof part === 'string')) return null;
  if (CODEX_POWERSHELL.test(command[0])) {
    let index = 1;
    while (CODEX_POWERSHELL_FLAGS.has(command[index]?.toLowerCase())) index += 1;
    const flag = command[index]?.toLowerCase();
    return (flag === '-command' || flag === '-c') && command.length === index + 2 ? script(command[index + 1]) : null;
  }
  // 셸 없이 바로 실행하는 argv 는 Codex 가 그대로 맞춰 본다(cmd /c·bash -lc 같은 래퍼는 첫 단어가 git 이 아니어서 앞부분이 맞지 않는다).
  return command;
}

/**
 * Codex 에서 이 판정을 막지 않고 Codex 실행 규칙의 승인 창에 맡겨도 되는가. Codex 훅은 묻기를 지원하지 않아(공식 hooks 문서 — ask 를 내면
 * 훅 실패로 보고 명령을 그대로 실행한다) 묻기 판정을 막는 것으로 바꾸는데, 그러면 Claude Code·Antigravity 와 달리 사용자가 직접 실행해야 한다.
 * 다음이 모두 참일 때만 true 다 — 아니면 종전처럼 막고 사용자 실행을 안내한다.
 * - 걸린 규칙이 모두 묻기이고 `codexPrompt` 가 있으며, Codex 가 맞춰 볼 argv 가 그 앞부분으로 시작한다(codexPolicyArgv).
 * - 저장소 실행 규칙 파일이 규칙 표에서 만든 내용과 같다.
 * - 지금의 Codex 프로세스가 그 파일이 마지막으로 바뀐 뒤에 시작했다 — 실행 규칙은 시작할 때 읽으므로, 그 전에 뜬 Codex 는 규칙이 없다.
 */
export function codexPromptCovers(verdict, toolInput, { rulesText, rulesModifiedAt, codexStartedAt, platform = process.platform, rules = RULES } = {}) {
  if (!verdict || verdict.decision !== 'ask' || rulesText !== renderCodexRules(rules)) return false;
  const argv = codexPolicyArgv(toolInput, platform);
  if (!argv) return false;
  const prefixed = verdict.rules.every((id) => {
    const prefix = rules.find((rule) => rule.id === id)?.codexPrompt;
    return Array.isArray(prefix) && prefix.every((word, index) => argv[index] === word);
  });
  if (!prefixed) return false;
  const started = typeof codexStartedAt === 'function' ? codexStartedAt() : codexStartedAt;
  return Number.isFinite(started) && Number.isFinite(rulesModifiedAt) && started > rulesModifiedAt;
}

const CODEX_RULES_FILE = fileURLToPath(new URL(`../${CODEX_RULES_PATH}`, import.meta.url));

function readCodexRules() {
  try {
    return { text: readFileSync(CODEX_RULES_FILE, 'utf8').replace(/\r\n/g, '\n'), modifiedAt: statSync(CODEX_RULES_FILE).mtimeMs };
  } catch {
    return { text: null, modifiedAt: null };
  }
}

/**
 * 이 훅을 띄운 가장 가까운 codex 프로세스의 시작 시각(ms). Windows 밖이거나 찾지 못하면 null 이다 — 위임하지 않는다.
 * `AGENT_GUARD_CODEX_PROCESS=none` 이면 찾지 않는다 — 위임을 끄는 쪽으로만 쓰이므로(시험이 Codex 안에서 돌아도 같은 판정을 내게 한다) 우회가 되지 않는다.
 */
function codexProcessStartedAt() {
  if (process.platform !== 'win32' || process.env.AGENT_GUARD_CODEX_PROCESS === 'none') return null;
  const script = `$id=${process.pid};for($i=0;$i -lt 16;$i++){$p=Get-CimInstance Win32_Process -Filter "ProcessId=$id";if(-not $p){break};`
    + `if($p.Name -match '^codex(\\.exe)?$'){[Console]::Out.Write($p.CreationDate.ToUniversalTime().ToString('o'));break};$id=$p.ParentProcessId}`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
  const at = Date.parse(result.stdout?.trim() ?? '');
  return Number.isFinite(at) ? at : null;
}

/** 판정을 각 도구의 출력 형식으로 바꾼다. 막지 않은 명령에는 승인을 대신 내리지 않는다(DEC-OPS-386 ②; 2026-11-01 Antigravity 설치본 실측에서 빈 출력·{} 는 PreToolUse 프로토콜 오류로 명령이 거부되고 allow 는 Always Allow 밖 명령까지 자동 승인하므로, Antigravity 는 Always Allow 캐시·기본 승인 흐름을 따르는 { decision: "ask" } 를 돌려준다). */
export function renderVerdict(agent, verdict) {
  if (agent === 'antigravity') {
    return JSON.stringify(verdict ? { decision: verdict.decision === 'ask' ? 'force_ask' : 'deny', reason: verdict.reason } : { decision: 'ask' });
  }
  if (!verdict) return '';
  const decision = agent === 'codex' && verdict.decision === 'ask' ? 'deny' : verdict.decision;
  const reason = agent === 'codex' && verdict.decision === 'ask'
    ? `사용자 승인이 필요한 작업이다 — 사용자에게 설명하고 승인 후 사용자가 직접 실행한다.\n${verdict.reason}`
    : verdict.reason;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(argv) {
  const at = argv.indexOf('--agent');
  const agent = at >= 0 ? argv[at + 1] : null;
  if (!AGENTS.has(agent)) {
    process.stderr.write('사용법: node scripts/agent-guard.mjs --agent claude|codex|antigravity\n');
    return;
  }
  let output = renderVerdict(agent, null);
  try {
    const input = JSON.parse(await readStdin());
    const hook = readHookInput(agent, input);
    if (hook) {
      const verdict = applyArgvRules(evaluate(hook.command, { cwd: hook.cwd }), hook.argv);
      // Codex 는 실행 규칙의 승인 창이 대신 물을 수 있는 명령이면 넘긴다(DEC-OPS-414) — 막지 않은 명령에 승인을 대신 내리지는 않는다.
      // 프로세스 시작 시각은 다른 조건이 다 맞을 때만 묻는다(PowerShell 조회가 1초 남짓 걸린다).
      const delegate = agent === 'codex' && verdict?.decision === 'ask' && (() => {
        const rules = readCodexRules();
        return codexPromptCovers(verdict, input?.tool_input, { rulesText: rules.text, rulesModifiedAt: rules.modifiedAt, codexStartedAt: codexProcessStartedAt });
      })();
      output = renderVerdict(agent, delegate ? null : verdict);
    }
  } catch (error) {
    // 판정할 수 없으면 막지 않는다 — 병합 권위는 CI 다. "걸린 규칙 없음"과 구분되게 단계 이름과 오류 이름만 남긴다.
    reportFailure('input', error);
  }
  if (output) process.stdout.write(output);
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  await main(process.argv.slice(2));
}
