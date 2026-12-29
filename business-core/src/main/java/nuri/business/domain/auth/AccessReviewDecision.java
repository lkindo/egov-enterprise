package nuri.business.domain.auth;

/** 한 줄의 판정. 이름이 {@code tb_acs_chck_trgt.jgmt_cd} 의 값이다. */
public enum AccessReviewDecision {
    /** 권한을 그대로 둔다. */
    KEEP(AccessReviewType.AUTHRT, false),
    /** 권한을 거뒀다. 판정과 회수는 같은 트랜잭션이다. */
    REVOKE(AccessReviewType.AUTHRT, true),
    /** 회수로 판정했을 때 이미 배정이 없었다. 사람이 고르는 값이 아니다. */
    GONE(AccessReviewType.AUTHRT, true),
    /** 조회 기록에 이상이 없다. */
    CLEAR(AccessReviewType.PRIVACY, false),
    /** 그 사람에게 확인할 것이 있다. 조치를 적어야 점검을 마칠 수 있다. */
    CHECK(AccessReviewType.PRIVACY, false);

    private final AccessReviewType type;
    private final boolean settled;

    AccessReviewDecision(AccessReviewType type, boolean settled) {
        this.type = type;
        this.settled = settled;
    }

    /** 이 종류의 점검에서 사람이 고를 수 있는 판정인가. */
    public boolean selectableFor(AccessReviewType reviewType) {
        return type == reviewType && this != GONE;
    }

    /** 실제 권한이 이미 거둬져 판정을 바꿀 수 없는가. */
    public boolean settled() {
        return settled;
    }

    /** 처음 판정할 때도 사유를 적어야 하는가. */
    public boolean needsReason() {
        return this == REVOKE || this == CHECK;
    }
}
