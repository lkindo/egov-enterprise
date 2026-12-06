import { createElement, type ComponentProps, type ElementType } from 'react';
import {
  LayoutDashboard,
  CalendarDays,
  MessageSquare,
  Settings,
  Users,
  ShieldCheck,
  CircleDot,
  UserCircle,
  BarChart3,
  BookOpen,
  ClipboardList,
  FileText,
  Building2,
  Database,
} from 'lucide-react';

function UserCheckIcon(props: ComponentProps<typeof Users>) {
  return createElement(Users, props);
}

/** DB 메뉴 이름(`menuNm`)에 맞춘 기본 아이콘 — UI 문구가 아니라 DB 데이터 키에 대한 시각 매핑이다. */
const MENU_ICON_MAP: Readonly<Record<string, ElementType>> = {
  '대시보드': LayoutDashboard,
  '관리자': Settings,
  '사용자관리': Users,
  '사용자 계정 및 권한 관리': Users,
  '보안관리': ShieldCheck,
  '통합 보안 및 접속 정책': ShieldCheck,
  '시스템관리': Settings,
  '시스템 설정': Settings,
  '게시판': MessageSquare,
  '업무': Users,
  '일정관리': CalendarDays,
  '스마트 일정/일지 관리': CalendarDays,
  '통계': LayoutDashboard,
  '감사 및 통계 모니터링': BarChart3,
  '알림마당': BookOpen,
  '사용자지원': UserCheckIcon,
  '설문조사': ClipboardList,
  '설문조사 및 투표 센터': ClipboardList,
  '마이페이지': UserCircle,
  '마이페이지관리': Settings,
  '공통코드관리': Database,
  '행정코드관리': Database,
  '기관코드수신': Database,
  '로그관리': FileText,
  '조직도 및 부서 관리': Building2,
  '기본': CircleDot,
};

export function navIconForMenu(menuNm: string, className?: string) {
  return createElement(MENU_ICON_MAP[menuNm] || CircleDot, {
    size: 18,
    'aria-hidden': true,
    className,
  });
}
