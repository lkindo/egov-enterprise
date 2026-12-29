package nuri.foundation.core.report;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

/**
 * 보고함(ADR-0073)에 자기 보고를 내주는 기능의 포트. 보고함은 업무 보고 기능이 가지고, 메모 보고처럼 따로 뺄 수 있는 기능은 이 포트로만
 * 이어진다.
 *
 * <p>구현은 로그인한 사람이 보내거나 받은 것만 내준다. 전체 조회 권한이 있어도 남의 보고를 싣지 않는다. 기능 권한은 컨트롤러가 아니라
 * 구현이 다시 확인한다 — 보고함의 주소는 업무 보고의 권한만 묻는다.</p>
 */
public interface ReportBoxSource {

    ReportBoxKind kind();

    /** 지금 사용자가 이 종류를 조회할 기능 권한이 있는가. 없으면 보고함은 이 원천을 부르지 않는다. */
    boolean readable();

    long count(ReportBoxQuery query);

    /** 조건에 맞는 것 가운데 {@link ReportBoxKey#NEWEST_FIRST} 순서로 앞의 {@code limit} 개. */
    List<ReportBoxKey> newest(ReportBoxQuery query, int limit);

    /** 방금 {@link #newest} 로 받은 번호의 내용. 순서는 정하지 않는다. 여는 것이 아니므로 읽은 때를 적지 않는다. */
    List<ReportBoxItem> describe(ReportBoxQuery query, Collection<Long> reportSns);

    /**
     * 받은 사람이 열면 처음 읽은 때를 적는다. 당사자가 아니거나 없으면 비어 있다. 의견을 남길 수 있는지는 자기 기능의 조건으로만 답한다 —
     * 보고함의 의견 권한은 보고함이 본다.
     */
    Optional<ReportBoxDetail> open(Long reportSn);

    /**
     * 받은 사람의 의견을 저장한다.
     *
     * @return 받은 사람이 아니거나 보고가 없으면 거짓
     */
    boolean leaveOpinion(Long reportSn, String opinion, String readToken);
}
