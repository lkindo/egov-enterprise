export interface OnlinePollManageVO {
  pollSn?: number;
  pollNm: string;
  // ⚠ 물리 컬럼은 varchar(8), DTO 는 @Size(max = 8) — 저장/전송 포맷은 'yyyyMMdd' 다.
  //   'yyyy-MM-dd'(10자)를 보내면 컨트롤러 @Valid 에서 400 이 난다.
  //   표시/입력 변환은 @/lib/format-date 를 쓴다.
  pollBgngYmd: string; // yyyyMMdd
  pollEndYmd: string; // yyyyMMdd
  pollKndCd: string; // COM039 (001: 찬반, 002: 선택)
  pollDsuseYn: string; // N: 사용, Y: 폐기
  pollAtmcDsuseYn?: string;
  frstRgtrId?: string;
  crtDt?: string;
  version?: number;
}

/** 조회용 집계와 쓰기 VO를 분리한다. 항목을 편집할 때만 번호와 이름을 명시적으로 보낸다. */
export interface OnlinePollManageDetailVO extends OnlinePollManageVO {
  pollArticles?: OnlinePollItemVO[];
  /** 현재 사용자가 이미 참여했는지(응답 전용). 참여 화면이 결과 모드로 연다(DIP V7). */
  hasVoted?: boolean;
}

export interface OnlinePollItemVO {
  pollSn: number;
  pollArtclSn?: number;
  pollArtclNm: string;
  pollIemCo?: number | null; // 집계 비공개 시 null 또는 생략
  frstRgtrId?: string;
  crtDt?: string;
}

export interface OnlinePollPartcptnVO {
  version: number;
  pollSn: number;
  pollArtclSn: number; // 선택한 항목 일련번호
  frstRgtrId?: string; // 사용자ID
}

/**
 * 관리 화면(OnlinePollAdminClient·SurveyStatsClient)이 쓰는 투표 DTO 형태.
 * 종전 OnlinePollAdminService 에 있던 인터페이스를 옮겼다 — 중복 컨트롤러
 * (/api/v1/admin/system/polls)를 지우고 관리 화면도 /api/v1/polls(PollUserService)를 쓴다.
 */
export interface OnlinePollDto {
  pollSn?: number;
  pollNm: string;
  /** 저장 포맷 'yyyyMMdd' (varchar(8) / @Size(max = 8)) — 10자 전송은 400 */
  pollBgngYmd: string;
  /** 저장 포맷 'yyyyMMdd' */
  pollEndYmd: string;
  pollKndCd: string;
  pollDsuseYn: string;
  pollAtmcDsuseYn?: string;
  pollArticles?: OnlinePollItemDto[];
  frstRgtrId?: string;
  crtDt?: string;
  version?: number;
}

export interface OnlinePollItemDto {
  pollArtclSn?: number;
  pollArtclNm: string;
  pollIemCo?: number | null;
}

export interface PollSearchParams {
  page?: number;
  size?: number;
  searchCondition?: string;
  searchKeyword?: string;
  /**
   * 목록 종류(2026-10-01 결정 21). 여론조사(유형 001·002)와 온라인 투표가 같은 테이블에 있어, 종전에는 두 관리
   * 화면이 서로의 항목까지 보였다. 비우면 둘 다 나온다(참여 화면).
   */
  kind?: 'SATISFACTION' | 'POLL';
  /** 진행 상태 필터(ACTIVE 진행중 · SCHEDULED 예정 · CLOSED 종료 · SUSPENDED 중지). */
  status?: 'ACTIVE' | 'SCHEDULED' | 'CLOSED' | 'SUSPENDED';
}
