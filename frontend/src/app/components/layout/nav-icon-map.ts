import { createElement, type ElementType } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bookmark,
  Briefcase,
  CalendarDays,
  CircleDot,
  ClipboardList,
  DoorOpen,
  FileInput,
  FileText,
  FolderOpen,
  HeartHandshake,
  Inbox,
  Layers,
  LayoutGrid,
  Library,
  LifeBuoy,
  NotebookPen,
  Mail,
  MessageCircleQuestion,
  Search,
  Settings,
  ShieldCheck,
  Users,
  Vote,
} from 'lucide-react';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import type { MenuInfo } from '@/types/foundation/menu';

interface RouteIconRule {
  /** 쿼리·끝 빗금을 뺀 화면 경로. 세그먼트 경계에서만 맞는다 — `/approvals` 는 `/approvals-archive` 를 잡지 않는다. */
  readonly prefix: string;
  readonly icon: ElementType;
  /** 여러 기본 메뉴가 이 화면을 쿼리로만 나눠 쓴다 — 쿼리 공유 번호표를 먼저 보고, 없으면 이 아이콘이다. */
  readonly sharedByQuery?: true;
}

/**
 * 사이드바 1단계 아이콘은 메뉴의 화면 경로로 고른다 — 도입 기관이 더한 메뉴도, 번호를 IDENTITY 로 받아 환경마다 다를 수 있는 메뉴(통계·행사 참가)도
 * 경로로 맞는다. 가장 긴 접두가 이긴다. '/'·'/admin' 처럼 거의 모든 화면을 덮는 접두와 쿼리 문자열은 넣지 않는다 — 모르는 화면은 대체 점으로
 * 남아야 틀린 아이콘이 붙지 않고, `경로?tab=` 문자열은 허브 탭 기여의 출처로 세어진다.
 */
const ROUTE_ICON_RULES: readonly RouteIconRule[] = [
  { prefix: '/smart-toolkit/dept-job', icon: Briefcase },
  { prefix: '/smart-toolkit/schedule', icon: CalendarDays },
  { prefix: '/smart-toolkit/work-report', icon: FileText },
  { prefix: '/approvals', icon: Inbox },
  { prefix: '/reports', icon: FileInput },
  { prefix: '/reservations', icon: DoorOpen },
  { prefix: '/documents', icon: FolderOpen },
  { prefix: '/meetings', icon: NotebookPen },
  { prefix: '/requests', icon: LifeBuoy },
  { prefix: '/admin/collaboration/scraps', icon: Bookmark },
  { prefix: '/admin/notifications', icon: Bell },
  { prefix: '/search', icon: Search },
  { prefix: '/admin/help', icon: BookOpen, sharedByQuery: true },
  { prefix: '/admin/uss/olh/online-manual', icon: FileText },
  { prefix: '/survey', icon: ClipboardList },
  { prefix: '/admin/survey', icon: ClipboardList },
  { prefix: '/admin/survey/polls', icon: Vote },
  { prefix: '/events', icon: CalendarDays },
  { prefix: '/admin/operation', icon: Briefcase },
  { prefix: '/admin/system', icon: Settings },
  { prefix: '/admin/system/logs', icon: Activity },
  { prefix: '/admin/system/monitoring', icon: Activity },
  { prefix: '/admin/stats', icon: BarChart3 },
];

/**
 * 경로로 가를 수 없는 기본 메뉴는 번호로 고른다(번호는 기본 시드 V2_2 가 값으로 넣은 menu_sn 만). 이 표는 한 화면(`/admin/help`)을 쿼리로만
 * 나눠 쓰는 메뉴라 메뉴 경로의 규칙이 sharedByQuery 일 때만 본다 — 번호를 다른 화면에 다시 쓴 메뉴에는 붙지 않는다. 모르는 번호는 그 화면의 아이콘이다.
 */
const QUERY_SHARED_MENU_ICONS: Readonly<Record<number, ElementType>> = {
  9030110: Users, // 커뮤니티
  2040000: Library, // 엔터프라이즈 위키
  2060000: BookOpen, // 자주 묻는 질문
  2070000: MessageCircleQuestion, // 질의응답
};

/**
 * 경로 없는 묶음의 번호표 — 자기 경로가 없거나 권한에 따라 경로가 떼인(openableMenus) 상위 메뉴일 때만 본다. 번호가 다른 환경에서는 하위 경로
 * 규칙으로 떨어진다.
 */
const GROUP_MENU_ICONS: Readonly<Record<number, ElementType>> = {
  1070000: Briefcase, // 업무·일정
  1080000: Inbox, // 결재·보고
  1090000: FolderOpen, // 회의·문서
  1100000: Bell, // 알림·찾기
  1020000: Mail, // 메시지·연락처
  9020000: Users, // 사용자·조직
  9020100: ShieldCheck, // 권한·보안
  9030000: Layers, // 콘텐츠 운영
  2030000: Briefcase, // 업무 지원
  9010000: Settings, // 시스템 설정
  9040000: Activity, // 로그·모니터링
  2010000: ClipboardList, // 설문·투표 관리
};

/**
 * 머리글 영역의 자기 경로는 사이드바 규칙에 머리글 전용 규칙을 더한 표로 고른다. 전용 규칙의 화면은 사이드바 1단계에 오지 않아 사이드바
 * 표에 두지 않는다 — 두면 사이드바에서 그 경로의 메뉴가 대체 점 대신 이 아이콘을 받는다.
 */
const AREA_ROUTE_ICON_RULES: readonly RouteIconRule[] = [
  ...ROUTE_ICON_RULES,
  { prefix: '/admin/work-hub', icon: LayoutGrid },
];

/**
 * 머리글 영역의 번호표 — 자기 경로가 없고 보이는 하위 메뉴가 한 아이콘으로 모이지 않는 영역만 본다. 참여는 V2_100 이 IDENTITY 로 받은
 * 번호라 번호가 다른 환경에서는 대체 점이다.
 */
const AREA_MENU_ICONS: Readonly<Record<number, ElementType>> = {
  1000000: LayoutGrid, // 나의 업무
  2000000: Users, // 소통·지식
  9040401: HeartHandshake, // 참여
  9000000: ShieldCheck, // 관리 센터
};

function routeRule(route: string | null, rules: readonly RouteIconRule[] = ROUTE_ICON_RULES): RouteIconRule | undefined {
  if (!route) return undefined;
  const raw = route.split(/[?#]/, 1)[0]!;
  const path = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
  let best: RouteIconRule | undefined;
  for (const rule of rules) {
    const matches = path === rule.prefix || path.startsWith(`${rule.prefix}/`);
    if (matches && (!best || rule.prefix.length > best.prefix.length)) best = rule;
  }
  return best;
}

/** 경로가 없는 묶음은 보이는 하위 메뉴가 모두 같은 경로 아이콘일 때만 그 아이콘을 쓴다 — 하나라도 모르거나 다르면 고르지 않는다. */
function sharedChildIcon(children: readonly MenuInfo[] | undefined): ElementType | undefined {
  let icon: ElementType | undefined;
  for (const child of children ?? []) {
    if (child.useYn === 'N') continue;
    const childIcon = routeRule(resolveMenuInternalRoute(child))?.icon;
    if (!childIcon || (icon && childIcon !== icon)) return undefined;
    icon = childIcon;
  }
  return icon;
}

function iconForMenu(item: MenuInfo): ElementType {
  const route = resolveMenuInternalRoute(item);
  if (route) {
    const rule = routeRule(route);
    // 규칙에 없는 화면은 번호와 무관하게 대체 점이다 — 번호를 다른 화면에 다시 쓴 메뉴에 옛 아이콘이 붙지 않는다.
    if (!rule) return CircleDot;
    return rule.sharedByQuery ? (QUERY_SHARED_MENU_ICONS[item.menuNo] ?? rule.icon) : rule.icon;
  }
  return GROUP_MENU_ICONS[item.menuNo] ?? sharedChildIcon(item.children) ?? CircleDot;
}

/** 사이드바 1단계 메뉴의 장식 아이콘 — 이름은 옆의 글자가 말한다. 색·전환 클래스는 부르는 쪽이 넘긴다. */
export function navIconForMenu(item: MenuInfo, className?: string) {
  return createElement(iconForMenu(item), {
    size: 18,
    'aria-hidden': true,
    className,
  });
}

/**
 * 자기 경로가 있는 영역은 그 경로로만 고른다(규칙에 없으면 번호와 무관하게 대체 점 — 사이드바와 같다). 경로가 없으면 보이는 하위 메뉴가
 * 모두 같은 경로 아이콘일 때 그 아이콘이고, 아니면 번호표다 — 사이드바 묶음(번호 → 하위)과 순서가 반대다.
 */
function iconForArea(area: MenuInfo): ElementType {
  const route = resolveMenuInternalRoute(area);
  if (route) {
    const rule = routeRule(route, AREA_ROUTE_ICON_RULES);
    if (!rule) return CircleDot;
    return rule.sharedByQuery ? (QUERY_SHARED_MENU_ICONS[area.menuNo] ?? rule.icon) : rule.icon;
  }
  return sharedChildIcon(area.children) ?? AREA_MENU_ICONS[area.menuNo] ?? CircleDot;
}

/** 머리글 서비스 영역의 장식 아이콘 — 이름은 옆의 글자가 말한다. 색 클래스는 부르는 쪽이 넘긴다. */
export function navIconForArea(area: MenuInfo, className?: string) {
  return createElement(iconForArea(area), {
    size: 14,
    'aria-hidden': true,
    className,
  });
}
