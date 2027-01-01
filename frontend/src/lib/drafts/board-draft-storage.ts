export const BOARD_DRAFT_PREFIX = 'egov-board-draft:v2:';

const LEGACY_BOARD_DRAFT_PREFIX = 'egov-draft-board_';
const LEGACY_BOARD_AUTOSAVE_KEY = 'autosave_bbs_write';

// 업무 본문은 브라우저 영속 저장소에 쓰지 않는다. 현재 문서의 메모리에서만 유지한다.
let sequence = 0;
function newStore() {
  return { epoch: ++sequence, drafts: new Map<string, string>(), files: new Map<string, File[]>() };
}
let active = newStore();
let suspended: { owner: string; store: typeof active } | null = null;

export const boardDraftMemoryStorage = {
  getItem: (key: string): string | null => active.drafts.get(key) ?? null,
  setItem: (key: string, value: string): void => { active.drafts.set(key, value); },
  removeItem: (key: string): void => { active.drafts.delete(key); active.files.delete(key); },
  clear: (): void => { suspended = null; active = newStore(); },
  getFiles: (key: string): File[] => [...(active.files.get(key) ?? [])],
  setFiles: (key: string, files: readonly File[]): void => {
    if (active.drafts.has(key)) active.files.set(key, [...files]);
  },
};
export const getBoardDraftEpoch = (): number => active.epoch;

/** 제출 성공은 그 제출이 시작된 보관소의 같은 글에만 적용한다. */
export function clearSubmittedSuspendedDraft(key: string, epoch: number): boolean {
  if (suspended?.store.epoch !== epoch) return false;
  suspended.store.drafts.delete(key);
  suspended.store.files.delete(key);
  return true;
}

type DraftOwner = { id: string; esntlId?: string; authorizationVersion: string };
const ownerKey = (user: DraftOwner) => JSON.stringify([user.id, user.esntlId, user.authorizationVersion]);

/** 재발급 후 사용자 확인이 끊기면 편집기와 늦은 쓰기에서 초안·첨부를 격리한다. */
export function suspendBoardDraftStorage(user: DraftOwner): void {
  suspended = { owner: ownerKey(user), store: active };
  active = newStore();
  purgePersistedBoardDraftStorage();
}

/** 로그아웃·만료·문서 이탈은 clear로 격리본도 폐기한다. 같은 사용자와 권한이 확인돼야 돌려놓는다. */
export function resetBoardDraftStorageForUser(user: DraftOwner): void {
  const pending = suspended;
  purgeBoardDraftStorage();
  if (pending && user.authorizationVersion && pending.owner === ownerKey(user)) {
    // 열려 있는 편집기가 갖고 있는 본문 미디어와 같은 세대다. 새 보관소에는 이 번호를 다시 쓰지 않는다.
    active = pending.store;
  }
}

export interface BoardDraftScope {
  /** 현재 인증 사용자/세션의 불투명 식별자. 익명·빈 값은 허용하지 않는다. */
  ownerId: string;
  boardId: string;
  action: 'create' | 'update';
  /** 신규 작성은 `new`, 수정은 실제 게시글 식별자를 사용한다. */
  recordId: string;
}

function segment(value: string, name: keyof BoardDraftScope): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`게시글 초안 ${name} 범위가 비어 있습니다.`);
  return encodeURIComponent(normalized);
}

/** 사용자/게시판/작업/레코드별 메모리 키. 구 영속 초안을 제거할 때도 같은 접두사를 쓴다. */
export function buildBoardDraftStorageKey(scope: BoardDraftScope): string {
  return [
    BOARD_DRAFT_PREFIX.slice(0, -1),
    segment(scope.ownerId, 'ownerId'),
    segment(scope.boardId, 'boardId'),
    scope.action,
    segment(scope.recordId, 'recordId'),
  ].join(':');
}

function removeMatching(storage: Storage, predicate: (key: string) => boolean): void {
  try {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .filter((key): key is string => key !== null && predicate(key));
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Safari private mode·storage policy 등으로 접근이 거부돼도 로그아웃/화면 렌더를 막지 않는다.
  }
}

function isLegacyBoardDraftKey(key: string): boolean {
  return key.startsWith(LEGACY_BOARD_DRAFT_PREFIX) || key === LEGACY_BOARD_AUTOSAVE_KEY;
}

/**
 * 과거 영속 초안은 내용을 읽거나 복원하지 않고 제거한다. 다른 저장값은 보존한다.
 * 공유 namespace였던 구 구현(legacy 키)은 소유자를 판별할 수 없으므로 함께 제거한다.
 */
export function purgePersistedBoardDraftStorage(storage?: Storage): void {
  try {
    if (!storage && typeof window === 'undefined') return;
    removeMatching(storage ?? window.localStorage,
      (key) => key.startsWith(BOARD_DRAFT_PREFIX) || isLegacyBoardDraftKey(key));
  } catch {
    // 브라우저가 localStorage 속성 접근 자체를 막아도 편집·로그아웃은 계속한다.
  }
}

/** 로그아웃/세션 만료 시 메모리를 지우고 기존 훅의 늦은 저장도 무효화한다. */
export function purgeBoardDraftStorage(storage?: Storage): void {
  boardDraftMemoryStorage.clear();
  purgePersistedBoardDraftStorage(storage);
}
