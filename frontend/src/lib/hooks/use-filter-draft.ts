'use client';

import { useCallback, useState } from 'react';

type FilterPrimitive = string | number | boolean;

/**
 * 비-키워드 상세 조회 조건의 초안(draft)과 적용값(applied)을 동기화하는 훅.
 *
 * - 값 타입을 원시값으로 제한해 매 렌더 새 객체/배열이 들어올 때의 무한 리렌더를 타입 단계에서 막는다.
 * - 키워드 입력 초안은 정규식 계약 보호를 위해 `KeywordFilter` 내부가 소유한다.
 * - 기간 필터를 즉시 조회하는 로그 화면(`logs/*`)에서는 사용하지 않는다.
 * - 외부에서 일부 조건이 바뀌면(칩 해제·세그먼트 전환·복귀) 바뀐 축만 초안에 반영해
 *   다른 미제출 초안을 보존한다(연쇄 effect 대신 렌더 중 상태 조정).
 */
export function useFilterDraft<T extends Record<string, FilterPrimitive>>(applied: T) {
  const [draft, setDraft] = useState<T>(applied);
  const [prevApplied, setPrevApplied] = useState<T>(applied);

  const keys = Object.keys(applied) as (keyof T)[];
  const changedKeys = keys.filter((key) => !Object.is(prevApplied[key], applied[key]));

  if (changedKeys.length > 0) {
    setPrevApplied(applied);
    setDraft((current) => {
      const next = { ...current };
      for (const key of changedKeys) {
        next[key] = applied[key];
      }
      return next;
    });
  }

  const isDirty = keys.some((key) => !Object.is(draft[key], applied[key]));

  const updateDraft = useCallback((patch: Partial<T>) => {
    setDraft((current) => ({ ...current, ...patch }));
  }, []);

  // 인자를 필수로 받아 비동기 콜백 뒤 옛 applied 클로저로 되돌리는 실수를 막는다.
  const resetDraft = useCallback((next: T) => {
    setDraft(next);
  }, []);

  return { draft, isDirty, updateDraft, resetDraft };
}
