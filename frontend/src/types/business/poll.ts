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

/**
 * 조회 응답 형태. 서버(OnlinePollService)는 목록·상세 모두에서 응답 선택지를 채워 내려주는데
 * **프런트 타입에 선언이 없어 화면이 존재 자체를 몰랐다.** 그래서 관리자는 자기가 만든
 * 설문의 선택지를 어디에서도 볼 수 없었다.
 *
 * ⚠ 쓰기 VO({@link OnlinePollManageVO})와 **분리해 둔다.** updatePoll 은 pollArticles 가 실려
 *   오면 항목을 clear-and-recreate 하는데, tb_onln_poll_rslt.poll_artcl_sn 외래키가 NO ACTION
 *   이라(V2_67) 투표가 한 건이라도 있으면 저장이 실패한다. 한 타입으로 합치면 폼 state 를 그대로
 *   spread 하는 순간 그 경로를 타므로, 타입 단계에서 못 섞이게 한다.
 */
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
}
