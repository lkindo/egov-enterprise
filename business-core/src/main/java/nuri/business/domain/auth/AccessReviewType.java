package nuri.business.domain.auth;

/** 점검의 종류. 이름이 {@code tb_acs_chck_info.chck_se_cd} 의 값이다. */
public enum AccessReviewType {
    /** 시작한 때의 권한 배정. 한 줄은 한 사람의 그룹 하나다. */
    AUTHRT,
    /** 정한 기간의 개인정보 조회 기록. 한 줄은 조회한 사람 한 명의 합계다. */
    PRIVACY
}
