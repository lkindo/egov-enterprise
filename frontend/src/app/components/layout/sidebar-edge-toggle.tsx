'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useSidebarCollapsed } from '@/lib/layout/use-sidebar-collapsed';
import { SIDEBAR_CONTENT_ID } from '@/lib/layout/sidebar-collapse-script';

/**
 * 넓은 화면(lg 이상)의 사이드바 접기·펼치기 — 사이드바 우측 상단 안쪽 경계에 밀착되는 28×44 도킹 그립 단추 하나.
 *
 * 사용자 결정: 머리글 로고 옆 아이콘·사이드바 맨 위 글자 단추·접힘 막대 대신 사이드바 우측 상단의 도킹 그립 하나만 남긴다.
 * 그래서 다음을 지킨다.
 *  - 늘 보인다. 마우스를 올려야 나타나는 방식은 찾기 어렵고 터치 화면에서는 보이지 않는다. 불투명한 카드 배경과
 *    input 경계선(`border-input`)으로 레일 위에서도 구분되며 호버는 중립 짝(`hover:bg-muted hover:text-foreground`)이다.
 *    접힌 상태에서는 `min-h-[2.75rem]`(44px) × `w-7`(28px) 세로 도킹 그립으로 WCAG 2.5.8 목표 크기를 충족한다.
 *  - 접어도 펴도 같은 높이다. 사이드바 상자(fixed, 위쪽 = 머리글 높이)는 접어도 폭만 줄고 위치는 그대로라, 그 안의 top-3 은
 *    늘 머리글 아래 0.75rem 이다. 데스크톱 상단 헤더(min-h-16)가 스크롤 영역 밖에 고정돼 메뉴·별표·스크롤바와 겹치지 않는다.
 *  - 우측 안쪽 경계에 밀착한다(`-right-px`). 사이드바 상자는 overflow 를 자르지 않고(스크롤은 안쪽 nav 컨테이너가 한다),
 *    z-[100] 이라 본문 위에 그려지며 대화상자 오버레이(z-[1000]) 아래에 있다.
 *  - 단추는 상태가 바뀌어도 DOM 에서 사라지지 않는다 — 접으면 globals.css 가 사이드바 상자 폭을 1.75rem 레일로 줄이고
 *    안쪽 내용 컨테이너만 display:none 으로 숨긴다. 그래서 누른 뒤에도 포커스가 이 단추에 그대로 있다(2.4.3). 단추가 늘 사이드바
 *    랜드마크(aside '주 메뉴') 안에 있어 axe region 규칙에도 걸리지 않는다.
 *
 * 이름은 고정하고 상태는 aria-expanded 로만 알린다(이름까지 바꾸면 상태를 두 번 말한다 — APG disclosure). 툴팁(title)도 이름과
 * 같다 — 이름과 다르면 접근 설명으로 노출돼 상태에서 나온 동작을 한 번 더 말한다. 방향은 아이콘(갈매기)이 말한다. 서버 렌더와
 * 하이드레이션 전의 짧은 동안 aria-expanded 는 펼침(true)으로 나간다(서버 스냅샷) — 접힌 채 새로고침하면 하이드레이션 직후
 * 바로잡히는 알려진 한계다. aria-controls 는 실제로 숨고 보이는 안쪽 내용 컨테이너를 가리킨다. 아이콘은 둘 다 그리고
 * <html data-sidebar-collapsed> 를 보는 CSS(sidebar-collapsed: 변형)가 하나만 보인다 — 새로고침 직후 하이드레이션 전에도 맞다.
 *
 * lg 미만의 서랍형 사이드바에서는 보이지 않는다(hidden lg:inline-flex, CSS 만 — 단일 DOM, ADR-0006). 서랍은 머리글의 '주 메뉴
 * 열기'와 서랍 안 '사이드바 닫기'가 맡는다. 인쇄에서는 globals.css 접힘 블록의 인쇄 규칙이 숨긴다.
 */
export function SidebarEdgeToggle() {
  const t = useTranslations('shell');
  const toggleLabel = t('sidebarToggle');
  const { collapsed, toggle } = useSidebarCollapsed();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      data-app-sidebar-edge-toggle=""
      onClick={toggle}
      aria-label={toggleLabel}
      aria-expanded={!collapsed}
      aria-controls={SIDEBAR_CONTENT_ID}
      title={toggleLabel}
      className="absolute -right-px top-3 z-10 hidden h-auto min-h-[2.75rem] w-7 rounded-l-[10px] rounded-r-none border border-input bg-card p-0 text-muted-foreground hover:border-primary hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset lg:inline-flex"
    >
      <ChevronLeft aria-hidden="true" data-sidebar-icon="collapse" className="size-4 sidebar-collapsed:hidden" />
      <ChevronRight aria-hidden="true" data-sidebar-icon="expand" className="hidden size-4 sidebar-collapsed:block" />
    </Button>
  );
}
