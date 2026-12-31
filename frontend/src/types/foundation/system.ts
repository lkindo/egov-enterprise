
import type { components } from '@/types/generated-api';

/**
 * 백엔드 신규 페이지 응답 모델 (PageResponse)
 * - list/content: 현재 페이지 데이터
 * - total/totalElements: 전체 레코드 수
 * - page: 현재 페이지 번호 (1-based)
 * - size: 페이지당 항목 수
 * - totalPage: 전체 페이지 수
 */
export interface PageResponse<T = unknown> {
  list: T[];
  total: number;
  page: number;
  size: number;
  totalPage: number;
}



export interface SearchParams {
  /** 서버가 @RequestParam("keyword") 로 받는 검색어 (부서 목록 등). searchKeyword 와 별개 축이다. */
  keyword?: string;
  /**
   * 페이지 번호(1부터). 모든 목록 API 가 같은 이름·기준을 사용한다(ADR-0036).
   */
  page?: number;
  /** 페이지당 건수(1~100). */
  size?: number;
  searchCondition?: string;
  searchKeyword?: string;
  searchWrd?: string;
  ntwrkId?: string;
  codeId?: string;
  sbscrbSttus?: string;
  [key: string]: unknown;
}

// Common Code
export interface CmmnClCode {
  clsfCd: string;
  clsfCdNm: string;
  clsfCdExpln: string;
  useYn: 'Y' | 'N';
  frstRgtrId?: string;
  lastMdfrId?: string;
  /** 낙관적 잠금 버전(V2_133). 수정할 때 읽은 값을 그대로 돌려보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부한다. */
  version?: number;
}

export interface CmmnCode {
  cdId: string;
  cdIdNm: string;
  cdIdExpln: string;
  useYn: 'Y' | 'N';
  clsfCd: string;
  clsfCdNm?: string;
  /** 낙관적 잠금 버전(V2_133). */
  version?: number;
  /** 이 제품이 이 그룹을 읽는 곳(서버가 기능별 기여로 채운다). 빈 목록이면 이 제품이 읽지 않는 그룹이다. */
  usages?: string[];
}

export interface CmmnDetailCode {
  cdId: string;
  dtlCd: string;
  dtlCdNm: string;
  dtlCdExpln: string;
  useYn: 'Y' | 'N';
  cdIdNm?: string;
  /** 낙관적 잠금 버전(V2_133). */
  version?: number;
}

// Menu

// Log

/** API 생성 계약을 로그 DTO의 단일 진실 공급원으로 사용한다. */
export type SysLog = components['schemas']['SysLogDto'];
export type LoginLog = components['schemas']['LoginLogDto'];

/**
 * 사용자 활동 로그. 개별 요청이 아니라 **사용자 × 서비스 × 메서드 × 일자 단위 집계**(복합키 `tb_user_log`)다.
 */
export type UserLog = components['schemas']['UserLogDto'];

// Login Log

// Web Log
export type WebLog = components['schemas']['WebLogDto'];

/**
 * 개인정보 조회 로그. 내용 자체가 개인정보라 `PRIVACY_READ`·`PRIVACY_EXPORT` 권한(기본 그룹 `ROLE_ADMIN`)이 필요하고,
 * `ROLE_SYSTEM` 은 다른 그룹이 권한을 줘도 강제 제외한다(`excludedGroups`).
 */
export type PrivacyLog = components['schemas']['PrivacyLogDto'];

/*
 * 전송 로그(TransferLog)는 테이블·요구사항이 정의돼 있지 않아 두지 않는다.
 */
