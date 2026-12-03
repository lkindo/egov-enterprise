'use client';

import type { UserOrgTab } from './user-org-prefetch';

/** 탭은 곧 라우트다 — 로컬 state 로만 바꾸면 공유·새로고침·뒤로가기가 복원되지 않고 사이드바 활성 표시도 어긋난다. */
export const TAB_ROUTE_MAP: Record<UserOrgTab, string> = {
  USERS: '/admin/user/manage',
  DEPTS: '/admin/user/departments',
  ABSENCES: '/admin/user/absences',
  POLICIES: '/admin/user/indvdl-info-policy',
};

/**
 * ⚠ 제목 문자열은 e2e 가 셀렉터로 쓴다 — `부서 및 조직 관리` 는 **exact** 로, `계정 및 사용자 관리` 는 **exact** 와
 *   `사용자 관리` **부분일치** 양쪽으로 찾는다.
 *   바꾸려면 그 스펙도 함께 고친다.
 */
export const TAB_META: Record<UserOrgTab, { title: string; description: string }> = {
  USERS: {
    title: '계정 및 사용자 관리',
    description: '등록된 계정을 조회하고 계정 정보·소속 부서·비밀번호를 관리합니다.',
  },
  DEPTS: {
    title: '부서 및 조직 관리',
    description: '부서를 등록하고 끌어서 상위 부서와 순서를 바꾼 뒤 조직 계층을 저장합니다.',
  },
  ABSENCES: {
    title: '부재 상태 관리',
    description: '전체 사용자 목록에서 각 사용자의 부재 여부를 확인하고 부재·복귀를 처리합니다.',
  },
  POLICIES: {
    title: '조직 정책',
    description: '로그인 정책·개인정보처리방침·권한 그룹을 편집하는 전용 화면으로 이동합니다.',
  },
};
