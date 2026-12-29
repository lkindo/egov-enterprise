'use client';

import { useCallback, useEffect, useState } from 'react';

/** 옮겨 가지 못했다고 보기까지. 브라우저의 이탈 확인에서 취소하면 알려 주는 일이 없다. */
const STAYED_MS = 10_000;

/**
 * 다른 사이트로 옮겨 가는 동안 화면을 잠근다. 옮겨 가지 않았으면 잠시 뒤에, 뒤로 가기로 이 화면이 그대로 되살아났으면 곧바로 푼다.
 *
 * @returns 옮겨 가는 중인지, 옮겨 가는 함수
 */
export function useLeavePage(): readonly [boolean, (url: string) => void] {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const stay = () => setLeaving(false);
    const restored = (event: PageTransitionEvent) => { if (event.persisted) stay(); };
    const timer = window.setTimeout(stay, STAYED_MS);
    window.addEventListener('pageshow', restored);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', restored);
    };
  }, [leaving]);
  const leave = useCallback((url: string) => {
    setLeaving(true);
    window.location.assign(url);
  }, []);
  return [leaving, leave];
}
