package nuri.business.domain.auth;

public interface AccessReviewRepositoryCustom {

    /** 이미 잠근 점검의 버전을 올린다. 줄만 바뀐 저장도 화면이 읽은 버전으로 견준다. */
    void touch(AccessReview locked);
}
