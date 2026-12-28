'use client';

import { useEffect } from 'react';

/** 브라우저가 떠날 때의 화면을 뒤로 가기로 그대로 되살린 때 부른다. 다른 사이트로 옮겨 가며 잠가 둔 단추를 여기서 푼다. */
export function usePageRestored(onRestored: () => void) {
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => { if (event.persisted) onRestored(); };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, [onRestored]);
}
