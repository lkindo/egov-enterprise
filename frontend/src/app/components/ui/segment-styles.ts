import { cn } from '@/lib/utils';

/*
 * 분절형 — 탭과 보기 전환(aria-pressed 묶음)의 한 모양이다. 테두리 묶음 안에 작은 높이의 항목을 나란히 두고, 좁으면 줄을 바꾼다.
 * 고른 항목은 연한 틴트 + 굵은 글자다. 틴트 면은 바탕과 1.1:1 대라 단서가 못 되고, 색 밖 단서는 굵기(500↔700)다 — 아이콘의
 * primary 는 색이라 단서가 아니다. 글자에는 primary 를 쓰지 않는다(연한 면 위에서 4.5:1 에 못 미치는 테마가 있다).
 * 항목 배열로 그릴 수 있으면 StandardTabs 를, 항목 안에 따로 둘 것(배지·설명 연결·꺼짐)이 있으면 Tab·button 에 이 두 값을 쓴다.
 * 묶음에 overflow 를 걸지 않는다 — 안여백(2px)이 포커스 윤곽선(바깥 4px)보다 얇아 윤곽선이 잘린다. 넘치면 줄을 바꾼다.
 */
export const SEGMENT_LIST_CLASS = 'flex w-fit max-w-full flex-wrap gap-y-0.5 rounded-md border border-border p-0.5';

export function segmentItemClass(selected: boolean): string {
  return cn(
    'flex h-[var(--control-h-sm)] shrink-0 items-center gap-2 whitespace-nowrap rounded px-3 text-xs transition-colors',
    'disabled:pointer-events-none disabled:opacity-50',
    selected
      ? 'bg-primary/10 font-bold text-foreground [&_svg]:text-primary'
      : 'font-medium text-muted-foreground hover:bg-muted hover:text-foreground',
  );
}
