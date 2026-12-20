interface Schedule {
  schdlSn: number;
  schdlSeCd: string; // 1 (부서) 2 (개인)
  schdlDeptId?: string;
  schdlKndCd?: string;
  // ⚠ 물리 컬럼은 varchar(8), DTO 는 @Size(max = 8) — 'yyyyMMdd' 다. 시각 정보는 스키마에 없다.
  //   (종전 주석 'yyyyMMddHHmm' 은 오기였고, 실제로 16자를 보내던 등록 화면은 400 을 받고 있었다.)
  schdlBgngYmd: string; // yyyyMMdd
  schdlEndYmd: string;  // yyyyMMdd
  schdlNm: string;
  schdlCn: string;
  schdlPlcNm?: string;
  schdlImprtCd?: string;
  schdlPicId?: string;
  atchFileSn?: number;
  reptSeCd?: string;
  frstRgtrId?: string;
  authorNm?: string;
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
  /** 페이지 번호(1부터, ADR-0036). */
  page?: number;
  size?: number;
}


