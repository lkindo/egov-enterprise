export interface ScheduleAttendee {
  esntlId?: string;
  userNm?: string;
  deptNm?: string;
  /** WAIT 미응답 · ACCEPT 참석 · DECLINE 불참 */
  atndRspnsCd?: string;
  rspnsDt?: string;
}

/** 같은 반복에서 지금 일정 뒤의 아직 끝나지 않은 회차. */
export interface FollowingSchedule {
  schdlSn: number;
  version: number;
  schdlBgngYmd: string;
  schdlBgngHm?: string;
  /** 날짜를 뺀 내용이 지금 일정과 똑같은가. 함께 고치기는 똑같은 회차에만 한다. */
  sameContents: boolean;
}

/** 같은 반복에서 내가 참석자이고 지금 일정과 같은 답을 옮길 수 있는 뒤 회차. */
export interface FollowingInvitation {
  schdlSn: number;
  version: number;
  schdlBgngYmd: string;
  /** 읽은 내 답. 다른 창에서 답을 바꿨는지 서버가 대조한다. */
  atndRspnsCd: 'WAIT' | 'ACCEPT' | 'DECLINE';
}

interface Schedule {
  schdlSn: number;
  schdlSeCd: string; // 공유 범위 1 부서, 2 개인, 3 전사
  /** 주관. 비어 있거나 1이면 개인, 2는 부서 공식, 3은 전사 공식. */
  psnSeCd?: string | null;
  schdlDeptId?: string;
  schdlKndCd?: string;
  // ⚠ 물리 컬럼은 varchar(8), DTO 는 @Size(max = 8) — 'yyyyMMdd' 다. 시각을 붙여 보내면 400 이다.
  schdlBgngYmd: string; // yyyyMMdd
  schdlEndYmd: string;  // yyyyMMdd
  /** 시작·종료 시각(HHmm). 둘 다 없으면 종일이다. */
  schdlBgngHm?: string;
  schdlEndHm?: string;
  /** 미리 알림을 보낼 때(MIN10·MIN30·HOUR1·DAY1·DAY0). 없으면 보내지 않는다. */
  bfhdNotiSeCd?: string;
  /** 참석자. 상세 조회에만 실린다. */
  attendees?: ScheduleAttendee[];
  attendeeCount?: number;
  /** 내 참석 응답. 참석자가 아니면 없다. */
  myAtndRspnsCd?: string;
  /** 반복에 속한 일정인가. */
  repeated?: boolean;
  /** 함께 고치거나 지울 수 있는 이후 회차. 상세 조회에서 그 권한이 있는 사람에게만 실린다. */
  following?: FollowingSchedule[];
  /** 지금 일정과 같은 답을 함께 할 수 있는 이후 회차. 상세 조회에서 참석자에게만 실린다. */
  followingInvitations?: FollowingInvitation[];
  schdlNm: string;
  schdlCn: string;
  schdlPlcNm?: string;
  schdlImprtCd?: string;
  schdlPicId?: string;
  atchFileSn?: number;
  reptSeCd?: string;
  frstRgtrId?: string;
  authorNm?: string;
  managerNm?: string;
  crtDt?: string;
  schdlIpAddr?: string;
  lastMdfrId?: string;
  mdfcnDt?: string;
  /** 현재 사용자가 수정·삭제할 수 있는가(서버 판정, DIP B4 P5). 버튼 노출에만 쓴다 — 인가는 서버가 집행한다. */
  editable?: boolean;
  deletable?: boolean;
  /** 낙관적 잠금 버전(V2_133). 수정할 때 읽은 값을 그대로 돌려보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부한다. */
  version?: number;
}



export interface DeptSchedule extends Schedule {
  schdlDeptId: string;
}

export interface ScheduleSearchParams {
  schdlSeCd?: string;
  schdlDeptId?: string;
  schdlBgngYmd?: string;
  schdlEndYmd?: string;
  schdlNm?: string;
  startDate?: string;
  endDate?: string;
  sortBy?: 'schdlBgngYmd';
  sortDir?: 'asc' | 'desc';
  /** 페이지 번호(1부터, ADR-0036). */
  page?: number;
  size?: number;
}


