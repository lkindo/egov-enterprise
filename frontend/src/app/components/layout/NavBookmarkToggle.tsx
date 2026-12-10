'use client';

import { Star } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import { useMenuBookmarkToggle } from '@/hooks/api/use-menu-bookmarks';
import { contentLang } from '@/i18n/content-lang';

/**
 * 사이드바 말단 메뉴의 즐겨찾기 토글(2026-09-26 DIP B5 F2).
 *
 * 즐겨찾기한 메뉴에서만 늘 보이고, 나머지는 행에 마우스를 올리거나 키보드로 초점을 옮겼을 때(마우스가 없는 기기는 늘) 보인다 — 모든 행에 별을
 * 늘어놓으면 메뉴 이름보다 별이 먼저 읽힌다. 상태는 aria-pressed 로 말한다.
 */
export function NavBookmarkToggle({ menuNo, menuNm }: { menuNo: number; menuNm: string }) {
  const t = useTranslations('shell');
  const { isBookmarked, toggleReady, togglePending, toggle } = useMenuBookmarkToggle(menuNo, menuNm);
  return (
    <button
      type="button"
      aria-pressed={isBookmarked}
      aria-busy={togglePending || undefined}
      disabled={!toggleReady || togglePending}
      onClick={() => void toggle()}
      className={cn(
        'absolute right-2 top-1/2 flex min-h-7 min-w-7 -translate-y-1/2 items-center justify-center rounded-md transition-opacity',
        // 켜진 별과 초점 고리는 primary 다 — 행 면(card·현재 위치 틴트·호버 muted) 위에서 두 프로필·두 모드 모두 3:1 이상이다.
        'focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary',
        // [2026-10-01] 마우스가 없는 기기(hover:none)에서는 늘 보인다 — 종전에는 보이지 않는 채로 터치에 토글됐다.
        isBookmarked ? 'opacity-100 text-primary' : 'opacity-0 text-muted-foreground group-hover/nav:opacity-100 [@media(hover:none)]:opacity-100',
      )}
    >
      <span className="sr-only">
        <span lang={contentLang(menuNm)}>{menuNm}</span> {t('bookmarkSuffix')}
      </span>
      <Star size={14} aria-hidden="true" className={cn(isBookmarked && 'fill-current')} />
    </button>
  );
}
