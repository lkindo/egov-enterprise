package nuri.business.domain.auth;

/** 점검의 상태. 이름이 {@code tb_acs_chck_info.chck_stts_cd} 의 값이다. */
public enum AccessReviewStatus {
    /** 진행 중. */
    DOING,
    /** 완료. */
    DONE,
    /** 취소. */
    RTRCN
}
