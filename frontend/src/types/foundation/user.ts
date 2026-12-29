// User Management Types

export interface UserManage {
  userId: string;
  userNm: string;
  pswd?: string;
  emlAddr?: string; // 백엔드 UserDto에서 nullable이며, 누락은 미지정으로 보존한다.
  groupId?: string;
  userSttsCd?: string; // 목록 projection에는 없으며 상세 응답에서만 제공될 수 있다.
  /** 연속 로그인 실패 잠금 여부('Y' 면 잠김). 상세 응답에서만 온다(DIP B4 P7). */
  lckYn?: string;
  /** 관리자가 초기화한 임시 비밀번호라 본인이 바꿔야 한다. 상세 응답에서만 온다(결정 18). */
  passwordChangeRequired?: boolean | null;
  /** 인증앱 추가 인증 사용 여부. 상세 응답에서만 온다(결정 18). */
  mfaEnabled?: boolean | null;
  /** 프로필 편집 버전(V2_156). 상세 응답에서만 온다 — 수정 요청이 연 때의 값을 그대로 돌려보낸다(다르면 409). */
  version?: number;
  sbscrbDe?: string;
  esntlId?: string;
  mblTelno?: string;
  areaNo?: string;
  middleTelno?: string;
  endTelno?: string;
  faxNo?: string; // Aligned with backend faxNo
  zip?: string;
  homeAddr?: string; // Aligned with backend homeAddr
  daddr?: string;
  ognzId?: string;
  emplNo?: string;
  gndrCd?: string;
  brthYmd?: string; // Aligned with backend brthYmd
  otpSecret?: string;
  /**
   * 직함. 목록 projection(UserRepositoryImpl 10필드)과 상세 응답 양쪽에 실려 온다.
   * 종전에는 서비스 매핑 whitelist 에 없어 서버가 보낸 값을 프런트가 버리고 있었다.
   */
  ofcpsNm?: string;
  /** 사무실 전화번호. 목록 projection 에 포함된다. */
  officeTelno?: string;
  /** 등록 일시(ISO). 목록 projection 에 포함되며 표기는 `toDisplayDateTime`/`toDisplayYmd` 가 소유한다. */
  crtDt?: string;
  /** 마지막으로 로그인한 시각. 사용자 목록에서만 오고, 기록이 없으면 없다. */
  lastLoginAt?: string;
  /** 권한 그룹 코드(응답 전용, 관리자 상세에서만 채운다 — UserDto.groups). */
  groups?: string[];
}

export interface UserSearchParams {
  /** 페이지 번호(1부터, ADR-0036). */
  page?: number;
  searchCondition?: string;
  searchKeyword?: string;
  sbscrbSttus?: string;
  size?: number;
  /** [2026-09-26 DIP B5 F4] 계정 상태(P 정상·A 승인 대기·D 비활성). 어휘 밖 값은 서버가 400 으로 거부한다. */
  userSttsCd?: string;
  /** 소속 부서(직속만). */
  ognzId?: string;
  /** [Wave 4] 서버 정렬 기준(userId·userNm·crtDt). 그 밖의 값은 서버가 400 으로 거부한다. */
  sortBy?: string;
  /** [Wave 4] 서버 정렬 방향. */
  sortDir?: 'asc' | 'desc';
  /** 로그인 잠금(Y 잠김·N 잠기지 않음). */
  lckYn?: string;
  absentOnly?: boolean;
}

export interface UserDto {
  userId: string;
  userNm: string;
  esntlId: string;
  role: string;
  groups?: string[];
  permissions?: string[];
  authorizationVersion?: string;
  emplNo?: string;
  ofcpsNm?: string;
  crtDt?: string;
  emlAddr?: string;
  mblTelno?: string;
  /** 프로필 편집 버전(V2_156) — 내 프로필 수정 요청에 그대로 싣는다. */
  version?: number;
}
