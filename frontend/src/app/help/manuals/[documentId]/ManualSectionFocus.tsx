'use client';

import { useEffect } from 'react';

const focusSection = (hash: string) => document.getElementById(hash.slice(1))?.focus({ preventScroll: true });

/** 주소와 목차가 가리키는 절에 키보드 초점도 둔다. 화면 안 이동은 앱 라우터가 가로채 스크롤만 한다. */
export function ManualSectionFocus({ contentsId }: { contentsId: string }) {
  useEffect(() => {
    // 본문은 문서를 다 읽은 뒤에 드러날 수 있어, 그 전에 절을 찾던 브라우저는 이동을 포기하고 맨 위에 머문다.
    if (window.scrollY === 0) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
    focusSection(window.location.hash);
    // 라우터는 문서 단계에서 누름을 멈추므로 그 앞의 창 단계에서 듣는다.
    const follow = (event: MouseEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(`#${contentsId} a`) : null;
      if (link) setTimeout(focusSection, 0, link.hash);
    };
    window.addEventListener('click', follow, true);
    return () => window.removeEventListener('click', follow, true);
  }, [contentsId]);
  return null;
}
