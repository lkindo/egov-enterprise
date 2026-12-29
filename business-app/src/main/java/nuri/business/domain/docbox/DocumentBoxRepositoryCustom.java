package nuri.business.domain.docbox;

public interface DocumentBoxRepositoryCustom {

    /** 잠근 문서함의 버전을 올린다. 대상은 다른 표라 그것만 바꾸면 문서함 행의 버전이 그대로 남는다. */
    void touch(DocumentBox locked);
}
