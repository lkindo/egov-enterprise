'use client';

import { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import {
  buildBoardDraftStorageKey,
  boardDraftMemoryStorage,
  clearSubmittedSuspendedDraft,
  getBoardDraftEpoch,
  purgePersistedBoardDraftStorage,
  type BoardDraftScope,
} from '@/lib/drafts/board-draft-storage';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/** 초안에 보관하는 입력. secret 은 비밀글 선택이다 — 함께 보관하지 않으면 복원한 글이 폼 기본값(공개)으로 돌아간다. */
interface DraftContent {
  title: string;
  content: string;
  secret?: boolean;
}

interface AutoSaveOptions {
  /** 사용자/세션·게시판·작업·레코드까지 포함한 초안 격리 범위. null이면 저장하지 않는다. */
  scope: BoardDraftScope | null;
  /** 복구 여부를 정하는 동안 쓰기만 멈춘다. 기존 초안 조회·복원은 유지한다. */
  enabled?: boolean;
  /** 자동 저장 간격 (ms). 기본 3000(3초) — 주석이 "30초" 라고 적혀 있었으나 실제 기본값은 3000 이다. */
  interval?: number;
  /** 저장이 활성화되는 최소 글자 수, 기본 10자 */
  minLength?: number;
  /** 초안 유효기간. 기본 24시간. */
  ttlMs?: number;
  /** 데이터 획득 함수 */
  getData: () => DraftContent;
  /** 데이터 복원 콜백 */
  onRestore?: (data: DraftContent) => void;
  /** 미제출 첨부도 같은 사용자·글 범위의 메모리에서만 보관한다. */
  getFiles?: () => File[];
  onRestoreFiles?: (files: File[]) => void;
}

interface DraftData extends DraftContent {
  version: 2;
  savedAt: string;
  expiresAt: number;
}

function readDraftFromStorage(fullKey: string | null, epochValue: number): DraftData | null {
  if (!fullKey || epochValue !== getBoardDraftEpoch()) return null;
  try {
    const raw = boardDraftMemoryStorage.getItem(fullKey);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<DraftData>;
    const valid = data.version === 2
      && typeof data.title === 'string'
      && typeof data.content === 'string'
      && (data.secret === undefined || typeof data.secret === 'boolean')
      && typeof data.savedAt === 'string'
      && typeof data.expiresAt === 'number'
      && Number.isFinite(data.expiresAt);
    if (!valid || data.expiresAt! <= Date.now()) {
      boardDraftMemoryStorage.removeItem(fullKey);
      return null;
    }
    return data as DraftData;
  } catch {
    try {
      boardDraftMemoryStorage.removeItem(fullKey);
    } catch {
      // 읽기뿐 아니라 삭제도 거부될 수 있다. 편집 화면은 계속 사용할 수 있어야 한다.
    }
    return null;
  }
}

/**
 * 현재 탭의 메모리에만 게시글을 임시 보관한다. 새로고침·문서 종료 후에는 복원되지 않는다.
 */
export function useAutoSaveDraft(options: AutoSaveOptions) {
  const {
    scope,
    enabled = true,
    interval = 3000,
    minLength = 10,
    ttlMs = DEFAULT_TTL_MS,
    getData,
    onRestore,
    getFiles,
    onRestoreFiles,
  } = options;
  const fullKey = useMemo(() => scope ? buildBoardDraftStorageKey(scope) : null, [scope]);
  const epoch = useMemo(() => ({ key: fullKey, value: getBoardDraftEpoch() }), [fullKey]);
  const clearedDataRef = useRef<string | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(() => {
    purgePersistedBoardDraftStorage();
    return readDraftFromStorage(fullKey, epoch.value)?.savedAt ?? null;
  });
  const [hasDraft, setHasDraft] = useState<boolean>(() => Boolean(readDraftFromStorage(fullKey, epoch.value)));

  // Use refs for callbacks to prevent infinite loops when inline functions are passed
  const onRestoreRef = useRef(onRestore);
  const getDataRef = useRef(getData);
  const getFilesRef = useRef(getFiles);
  const onRestoreFilesRef = useRef(onRestoreFiles);

  useEffect(() => {
    onRestoreRef.current = onRestore;
    getDataRef.current = getData;
    getFilesRef.current = getFiles;
    onRestoreFilesRef.current = onRestoreFiles;
  }, [onRestore, getData, getFiles, onRestoreFiles]);

  // 저장 실행
  const saveDraft = useCallback(() => {
    if (!enabled || !fullKey || ttlMs <= 0 || epoch.value !== getBoardDraftEpoch()) return;
    const data = getDataRef.current();
    const { title, content, secret } = data;

    // 최소 글자 수 미만이면 저장하지 않음
    if ((title + content).length < minLength) return;
    if (JSON.stringify(data) === clearedDataRef.current) return;

    const draft: DraftData = {
      version: 2,
      title,
      content,
      ...(secret === undefined ? {} : { secret }),
      savedAt: new Date().toISOString(),
      expiresAt: Date.now() + ttlMs,
    };

    try {
      boardDraftMemoryStorage.setItem(fullKey, JSON.stringify(draft));
      boardDraftMemoryStorage.setFiles(fullKey, getFilesRef.current?.() ?? []);
      setLastSavedAt(draft.savedAt);
      setHasDraft(true);
    } catch {
      // 임시 보관 실패가 편집을 막지 않게 한다.
    }
  }, [enabled, fullKey, minLength, ttlMs, epoch]);

  const readDraft = useCallback((): DraftData | null => {
    return readDraftFromStorage(fullKey, epoch.value);
  }, [fullKey, epoch]);

  // 복원
  const restoreDraft = useCallback((): DraftData | null => {
    const data = readDraft();
    if (data) {
      if (fullKey) onRestoreFilesRef.current?.(boardDraftMemoryStorage.getFiles(fullKey));
      onRestoreRef.current?.({
        title: data.title, content: data.content, ...(data.secret === undefined ? {} : { secret: data.secret }),
      });
    }
    return data;
  }, [readDraft, fullKey]);

  // 보관한 초안만 버린다. 지금 입력은 아직 저장하지 않은 것이라 다시 보관된다.
  const discardDraft = useCallback(() => {
    if (epoch.value !== getBoardDraftEpoch()) return;
    if (fullKey) boardDraftMemoryStorage.removeItem(fullKey);
    setHasDraft(false);
    setLastSavedAt(null);
  }, [fullKey, epoch]);

  // 삭제 (정상 제출 시 호출)
  const clearDraft = useCallback(() => {
    if (epoch.value === getBoardDraftEpoch()) discardDraft();
    else if (!fullKey || !clearSubmittedSuspendedDraft(fullKey, epoch.value)) return;
    clearedDataRef.current = JSON.stringify(getDataRef.current());
  }, [discardDraft, epoch, fullKey]);

  // fullKey 변경 시 임시저장 상태 동기화
  const [prevFullKey, setPrevFullKey] = useState(fullKey);
  if (fullKey !== prevFullKey) {
    setPrevFullKey(fullKey);
    purgePersistedBoardDraftStorage();
    const existing = readDraft();
    if (existing) {
      setHasDraft(true);
      setLastSavedAt(existing.savedAt);
    } else {
      setHasDraft(false);
      setLastSavedAt(null);
    }
  }

  // 주기적 자동 저장
  useEffect(() => {
    if (!enabled) return;
    intervalRef.current = setInterval(() => {
      saveDraft();
    }, interval);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [enabled, saveDraft, interval]);

  // 메모리 초안은 문서 종료를 넘지 못하므로, 미제출 입력이 있으면 브라우저 이탈 확인을 요청한다.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const data = getDataRef.current();
      if (!fullKey || epoch.value !== getBoardDraftEpoch() || !(data.title + data.content).length
        || JSON.stringify(data) === clearedDataRef.current) return;
      saveDraft();
      event.preventDefault();
      event.returnValue = '';
    };
    const handlePageHide = () => boardDraftMemoryStorage.clear();

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [saveDraft, fullKey, epoch]);

  return {
    /** 기존 임시저장 데이터 존재 여부 */
    hasDraft,
    /** 임시저장 데이터 복원 */
    restoreDraft,
    /**
     * 복원하지 않고 초안 내용만 읽는다(2026-09-27 DIP B5 F9). 수정 화면은 저장된 글로 채워져 있어, 초안이 그 글과
     * 다를 때만 복구를 물어야 한다 — 같은 내용을 묻는 것은 소음이다.
     */
    peekDraft: readDraft,
    /** 임시저장 데이터 삭제 (정상 제출 시 호출) */
    clearDraft,
    /** 임시저장 데이터만 버리고 지금 입력은 계속 보관 (다른 내용을 불러와 편집을 이어 갈 때 호출) */
    discardDraft,
    /** 수동으로 즉시 저장 */
    saveDraft,
    /** 마지막 저장 시각 (ISO string) */
    lastSavedAt,
  };
}
