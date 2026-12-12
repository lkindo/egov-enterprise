import type { AppMessages } from '@/i18n/catalog';

/**
 * 로그아웃 직전·세션을 잃었을 때 끝내야 하는 일(2026-11-25 품질 평가).
 *
 * <p>로그아웃은 {@code markSignedOut()} 으로 그 뒤의 요청을 막는다(DIP B4). 그래서 화면이 사라지며 보내던 일 — 결재함의 되돌리기 대기 중
 * 승인 — 이 그 표지에 막혀 조용히 사라졌다. 그런 일은 여기에 등록하고, 로그아웃은 표지를 세우기 전에 등록된 일을 끝까지(상한 시간까지)
 * 기다린다. 다른 탭의 로그아웃·세션 만료처럼 이미 세션이 끝나 보낼 수 없는 경로는 {@link runOnSessionLost} 로 남은 일을 정리하고, 사용자가
 * 다시 로그인할 때 볼 안내({@link rememberSignOutNotice})를 남긴다.
 *
 * <p>기능 모듈이 이 코어 모듈에 등록한다(역방향 import 없음) — 기능이 빠진 생성물에는 등록도 없다. 등록은 기능별 고정 키라 모듈이 다시
 * 평가돼도(HMR) 하나만 남는다.
 */
type BeforeSignOutTask = () => Promise<unknown> | unknown;

const beforeSignOut = new Map<string, BeforeSignOutTask>();
const onSessionLost = new Map<string, () => void>();

/** 로그아웃 직전에 할 일을 기능별 키로 등록한다. 돌려준 함수로 등록을 푼다. */
export function registerBeforeSignOut(key: string, task: BeforeSignOutTask): () => void {
  beforeSignOut.set(key, task);
  return () => {
    if (beforeSignOut.get(key) === task) beforeSignOut.delete(key);
  };
}

/**
 * 로그아웃이 기다리는 상한. API 요청 시간 제한(15초, lib/api/client)보다 길게 둔다 — 그 안에 대기 중 승인의 성공·실패가 정해져
 * 결과를 모른 채 로그아웃하지 않는다. 그래도 넘기면 남은 일은 {@link runOnSessionLost} 로 넘겨 안내를 남긴다.
 */
export const BEFORE_SIGN_OUT_TIMEOUT_MS = 20_000;

/** 등록된 일을 모두 시작하고, 모두 끝나거나 상한 시간이 지날 때까지 기다린다. 실패는 삼킨다(등록한 쪽이 알린다). */
export async function runBeforeSignOut(timeoutMs: number = BEFORE_SIGN_OUT_TIMEOUT_MS): Promise<{ timedOut: boolean }> {
  if (beforeSignOut.size === 0) return { timedOut: false };
  const running = [...beforeSignOut.values()].map((task) => Promise.resolve().then(task).catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  try {
    const outcome = await Promise.race([Promise.allSettled(running).then(() => 'done' as const), deadline]);
    return { timedOut: outcome === 'timeout' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 세션이 이미 끝나 보낼 수 없을 때(다른 탭 로그아웃·만료·상한 초과) 할 일을 기능별 키로 등록한다. 동기로 끝내야 한다. */
export function registerOnSessionLost(key: string, task: () => void): () => void {
  onSessionLost.set(key, task);
  return () => {
    if (onSessionLost.get(key) === task) onSessionLost.delete(key);
  };
}

/** 등록된 세션 상실 정리를 부른다. 하나의 실패가 나머지를 막지 않는다. 페이지를 떠나기 직전에 부른다. */
export function runOnSessionLost(): void {
  for (const task of onSessionLost.values()) {
    try {
      task();
    } catch {
      // 정리 실패가 로그아웃·이동을 막지 않는다.
    }
  }
}

const NOTICE_KEY = 'egov.sign-out-notices.v2';

/**
 * 다시 로그인할 때 보일 안내 — 문장이 아니라 카탈로그 키와 값이다(ADR-0063: 로그인 화면이 현재 로케일로 그린다). 건수 같은 값만 싣고
 * 사용자·문서 식별자나 제목은 싣지 않는다.
 */
export type SignOutNoticeKey = `signOut.${keyof AppMessages['signOut'] & string}`;

/** 값을 받지 않는 안내. 여기에 없는 안내는 모두 건수(`{count}`)를 받는다. */
const PLAIN_NOTICE_KEYS = ['signOut.serverLogoutUnconfirmed'] as const satisfies readonly SignOutNoticeKey[];
type PlainSignOutNoticeKey = typeof PLAIN_NOTICE_KEYS[number];

/** 건수를 받는 안내의 값 — 인자를 빠뜨린 안내가 저장돼 로그인 화면에서 번역 오류로 깨지지 않게 타입이 요구한다. */
export type SignOutNoticeValues = {
  count: number;
};

export interface SignOutNotice {
  key: SignOutNoticeKey;
  values?: SignOutNoticeValues;
}

function isNotice(value: unknown): value is SignOutNotice {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { key?: unknown; values?: unknown };
  if (typeof candidate.key !== 'string' || !candidate.key.startsWith('signOut.')) return false;
  if ((PLAIN_NOTICE_KEYS as readonly string[]).includes(candidate.key)) return candidate.values === undefined;
  // 그 밖의 안내 문구는 건수를 받는다 — 건수가 없거나 0 이상의 정수가 아닌 저장 값은 로그인 화면을 번역 오류로 깨뜨리지 않게 버린다.
  if (!candidate.values || typeof candidate.values !== 'object') return false;
  const count = (candidate.values as { count?: unknown }).count;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0;
}

/**
 * 안내는 읽어도 지우지 않는다 — 로그인 화면은 로그아웃 응답보다 먼저 뜨기도 하고(사용자가 비면 화면이 먼저 옮겨 간다) 그 뒤 페이지를
 * 새로 읽기도 하므로, 읽으면서 꺼내면 늦게 남은 안내가 앞서 보인 안내를 밀어내거나 새로 읽은 화면에서 사라진다. 이 탭에 누군가
 * 로그인하면({@link clearSignOutNotices}) 지난 로그아웃의 안내는 끝난다.
 */
const noticeListeners = new Set<() => void>();

function notifyNoticeListeners(): void {
  for (const listener of noticeListeners) listener();
}

/** 로그인 화면이 떠 있는 동안 안내가 남거나 지워지면 알린다(useSyncExternalStore). */
export function subscribeSignOutNotices(listener: () => void): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

/**
 * 종전 형식(v1, 2026-11-26 이전 배포)은 한국어 문장을 그대로 남겼다. 배포를 사이에 두고 같은 탭에 남은 안내를 잃지 않도록, 그 형식이
 * 남기던 두 문장만 건수와 함께 키로 옮기고 지운다. 다른 문장은 이 형식이 남긴 적이 없으므로 버린다.
 */
const LEGACY_NOTICE_KEY = 'egov.sign-out-notices.v1';
const LEGACY_NOTICE_PATTERNS: readonly [RegExp, SignOutNoticeKey][] = [
  [/^세션이 끝나 보내지 못한 승인이 (\d+)건 있습니다\./, 'signOut.unsentApprovals'],
  [/^결과를 확인하지 못한 승인이 (\d+)건 있습니다\./, 'signOut.unconfirmedApprovals'],
];

function legacyNotices(raw: string): SignOutNotice[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  // 종전 형식은 같은 종류의 문장이 건수만 달리 여럿 쌓일 수 있었다 — 새 형식처럼 같은 키는 나중 것(최신)만 남긴다.
  const byKey = new Map<SignOutNoticeKey, SignOutNotice>();
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    for (const [pattern, key] of LEGACY_NOTICE_PATTERNS) {
      const count = pattern.exec(item)?.[1];
      if (count === undefined) continue;
      byKey.delete(key);
      byKey.set(key, { key, values: { count: Number(count) } });
    }
  }
  return [...byKey.values()];
}

/** 남긴 안내를 읽는다. 종전 형식이 남긴 안내는 새 형식으로 옮겨 적고 종전 키를 지운다 — 같은 키는 새 형식의 것이 남는다. */
function storedNotices(): SignOutNotice[] {
  let legacy: SignOutNotice[] = [];
  try {
    const raw = window.sessionStorage.getItem(LEGACY_NOTICE_KEY);
    if (raw !== null) {
      window.sessionStorage.removeItem(LEGACY_NOTICE_KEY);
      legacy = legacyNotices(raw);
    }
  } catch {
    // 종전 형식을 읽지 못하면 그 안내만 잃는다.
  }
  let current: SignOutNotice[] = [];
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(NOTICE_KEY) ?? '[]') as unknown;
    if (Array.isArray(parsed)) current = parsed.filter(isNotice);
  } catch {
    // 읽지 못한 저장 값은 안내가 없는 것으로 본다.
  }
  if (legacy.length === 0) return current;
  const merged = [...legacy.filter((notice) => !current.some((item) => item.key === notice.key)), ...current];
  try {
    window.sessionStorage.setItem(NOTICE_KEY, JSON.stringify(merged));
  } catch {
    // 옮겨 적지 못하면 이번에 읽은 화면에만 보인다.
  }
  return merged;
}

/** 다시 로그인할 때 보일 안내를 남긴다(이 탭의 세션 저장소). 같은 키는 새 값으로 바꾸고 다른 안내는 그대로 둔다. */
export function rememberSignOutNotice(key: PlainSignOutNoticeKey): void;
export function rememberSignOutNotice(key: Exclude<SignOutNoticeKey, PlainSignOutNoticeKey>, values: SignOutNoticeValues): void;
export function rememberSignOutNotice(key: SignOutNoticeKey, values?: SignOutNoticeValues): void {
  try {
    const list = storedNotices().filter((notice) => notice.key !== key);
    list.push(values === undefined ? { key } : { key, values });
    window.sessionStorage.setItem(NOTICE_KEY, JSON.stringify(list.slice(-5)));
  } catch {
    // 저장소를 쓸 수 없으면 안내만 잃는다.
  }
  notifyNoticeListeners();
}

/** 남긴 안내를 지운다 — 이 탭에 사용자가 로그인했을 때 부른다. 지운 것이 있을 때만 로그인 화면에 알린다. */
export function clearSignOutNotices(): void {
  let removed = false;
  try {
    for (const storageKey of [NOTICE_KEY, LEGACY_NOTICE_KEY]) {
      if (window.sessionStorage.getItem(storageKey) === null) continue;
      window.sessionStorage.removeItem(storageKey);
      removed = true;
    }
  } catch {
    // 저장소를 쓸 수 없으면 남긴 안내도 없다.
  }
  if (removed) notifyNoticeListeners();
}

/**
 * 로그인 화면이 보일 안내의 스냅숏(useSyncExternalStore) — 저장소의 내용이 같으면 같은 목록 객체를 돌려줘, 같은 화면의 다시 그리기와
 * Strict Mode 의 이중 렌더가 새 목록으로 보지 않는다. 서버 렌더는 빈 목록이다.
 */
const NO_NOTICES: readonly SignOutNotice[] = Object.freeze([]);
let snapshot: readonly SignOutNotice[] = NO_NOTICES;
let snapshotContent = '[]';

export function signOutNoticesSnapshot(): readonly SignOutNotice[] {
  const notices = storedNotices();
  const content = JSON.stringify(notices);
  if (content !== snapshotContent) {
    snapshotContent = content;
    snapshot = notices.length === 0 ? NO_NOTICES : Object.freeze(notices);
  }
  return snapshot;
}

export function serverSignOutNoticesSnapshot(): readonly SignOutNotice[] {
  return NO_NOTICES;
}
