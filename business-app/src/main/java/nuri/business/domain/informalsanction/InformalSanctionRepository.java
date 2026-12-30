package nuri.business.domain.informalsanction;

import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Lock;
import jakarta.persistence.LockModeType;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

/**
 * 비정형 결재 Repository
 */
public interface InformalSanctionRepository extends JpaRepository<InformalSanction, Long>, InformalSanctionRepositoryCustom {
    /** 목록 조회 공통 날짜·상태 조건. */
    String LIST_DATE_AND_STATUS = " and (:fromYmd is null or s.reqYmd >= :fromYmd) and (:toYmd is null or s.reqYmd <= :toYmd)"
            + " and (:status is null or s.aprvYn = :status)";

    /**
     * 목록 조회 조건 — 비어 있는 조건은 걸지 않는다. 검색어는 서비스가 소문자·LIKE 이스케이프를
     * 마친 패턴이고, 기간은 요청일(yyyyMMdd) 포함 범위다. 검색어는 제목과 문서 번호에서 찾는다 — 알림이 말하는
     * '결재(번호 N)' 으로 문서를 찾을 수 있어야 한다.
     */
    String LIST_FILTER = " and (:keyword is null or s.docTtl ilike :keyword escape '!'"
            + " or cast(s.ifmlAtrzSn as string) like :keyword escape '!')"
            + LIST_DATE_AND_STATUS;

    /** '내가 올린 결재'. 아래 네 조건은 네 목록과 통합 검색이 함께 쓴다 — 어느 한쪽에만 고치지 않는다. */
    String SUBMITTED = "s.aplcntId = :userId";

    /** 지금 내 차례인 결재선. */
    String MY_TURN = "exists (select d.id from InformalSanctionDetail d where d.id.ifmlAtrzSn = s.ifmlAtrzSn "
            + "and d.id.atrzCycl = s.atrzCycl and d.id.userId = :userId and d.aprvYn = 'A')";

    /**
     * [V2_151] 대기함 — 내 차례인 문서와, 오늘 나에게 결재를 맡긴 사람({@code delegators}, 비어 있으면 부르지 않는다)의 차례인
     * 문서다. 내가 기안했거나 그 차수 결재선에 내가 있는 문서는 대리결재로 싣지 않는다(서비스의 대리결재 판정과 같다).
     */
    String PENDING_WITH_SUBSTITUTION = "s.aprvYn = 'A' and (" + MY_TURN + " "
            + "or (s.aplcntId <> :userId and not exists (select own.id from InformalSanctionDetail own "
            + "where own.id.ifmlAtrzSn = s.ifmlAtrzSn and own.id.atrzCycl = s.atrzCycl "
            + "and (own.id.userId = :userId or own.sbtAprvrId = :userId)) "
            + "and exists (select p.id from InformalSanctionDetail p where p.id.ifmlAtrzSn = s.ifmlAtrzSn "
            + "and p.id.atrzCycl = s.atrzCycl and p.aprvYn = 'A' and p.id.userId in :delegators)))";

    /** 문서의 현재 상태와 관계없이 본인이 결정한 차수의 라인이 있는 문서. [V2_151] 대리결재자로 대신 결정한 줄도 본인이 결정한 줄이다. */
    String PROCESSED = "exists (select d.id from InformalSanctionDetail d "
            + "where d.id.ifmlAtrzSn = s.ifmlAtrzSn and (d.id.userId = :userId or d.sbtAprvrId = :userId) "
            + "and d.aprvYn in :aprvYns)";

    /**
     * '참조된 결재' — 내가 참조자로 지정된 문서. 참조는 추가만 하므로 문서의 상태·차수와 관계없이 남는다.
     * 대기함·처리함과 달리 결재선 표를 보지 않는다(참조자는 결재하지 않는다).
     */
    String REFERENCED = "exists (select r.id from InformalSanctionReference r "
            + "where r.id.ifmlAtrzSn = s.ifmlAtrzSn and r.id.userId = :userId)";

    /**
     * 대리결재 위임 없이 지금 차수의 제목을 보는 참여자인가(처리함 목록의 {@code toDtoPage(..., aprvrId)} 와 같은 판정).
     * 이전 차수에만 참여한 결재자는 {@link #LATEST_PARTICIPATED_HISTORY_TITLE} 만 검색 대상으로 삼아 재상신 새 제목을 추론할 수 없다.
     */
    String SEES_CURRENT_TITLE_WITHOUT_DELEGATION = "(" + SUBMITTED + " or " + REFERENCED
            + " or exists (select c.id from InformalSanctionDetail c where c.id.ifmlAtrzSn = s.ifmlAtrzSn "
            + "and c.id.atrzCycl = s.atrzCycl and (c.id.userId = :userId or c.sbtAprvrId = :userId)))";

    /** 지금 차수의 제목을 보는 참여자인가(통합 검색용 — 오늘 대리결재 위임으로 대기 중인 문서 포함). */
    String SEES_CURRENT_TITLE = "(" + SEES_CURRENT_TITLE_WITHOUT_DELEGATION + " or (" + PENDING_WITH_SUBSTITUTION + "))";

    /** 이전 차수에만 참여한 결재자가 마지막으로 참여한 차수의 제목 검색 조건. */
    String LATEST_PARTICIPATED_HISTORY_TITLE = "exists ("
            + "select h.id from InformalSanctionHistory h where h.id.ifmlAtrzSn = s.ifmlAtrzSn "
            + "and h.docTtl ilike :keyword escape '!'"
            + " and h.id.atrzCycl = (select max(l.id.atrzCycl) from InformalSanctionDetail l "
            + "where l.id.ifmlAtrzSn = s.ifmlAtrzSn and (l.id.userId = :userId or l.sbtAprvrId = :userId)))";

    /** 처리함 전용 목록 조건 — 이전 차수 참여자는 현재 {@code s.docTtl} 대신 마지막 참여 차수 이력 제목만 검색한다(ADR-0076). */
    String PROCESSED_LIST_FILTER = " and (:keyword is null or cast(s.ifmlAtrzSn as string) like :keyword escape '!'"
            + " or (" + SEES_CURRENT_TITLE_WITHOUT_DELEGATION + " and s.docTtl ilike :keyword escape '!')"
            + " or (not " + SEES_CURRENT_TITLE_WITHOUT_DELEGATION + " and " + LATEST_PARTICIPATED_HISTORY_TITLE + "))"
            + LIST_DATE_AND_STATUS;

    /**
     * 네 목록 가운데 하나에라도 있는 문서를 제목과 문서 번호로 찾는다(ADR-0076). 상세의 열람 조건({@link #findByIdAndParticipant})을 쓰지
     * 않는다 — 아직 차례가 오지 않은 결재자도 상세는 열 수 있어, 그 조건을 쓰면 목록에 없던 문서가 미리 보인다. 제목은 그 사람에게 보이는
     * 것({@link #SEES_CURRENT_TITLE})과 같은 조건을 {@code ilike} 분기로 풀어 pg_trgm 인덱스를 탈 수 있게 한다. 돌려주는 것은 문서의 지금 모습이라,
     * 부르는 쪽이 목록과 같은 변환으로 보이는 차수의 제목을 만들어야 한다.
     */
    @Query("select s from InformalSanction s where (" + SUBMITTED
            + " or (" + PENDING_WITH_SUBSTITUTION + ") or " + PROCESSED + " or " + REFERENCED + ")"
            + " and (cast(s.ifmlAtrzSn as string) like :keyword escape '!' or ("
            + SEES_CURRENT_TITLE + " and s.docTtl ilike :keyword escape '!')"
            + " or (not " + SEES_CURRENT_TITLE + " and " + LATEST_PARTICIPATED_HISTORY_TITLE + "))"
            + " order by s.reqYmd desc, s.ifmlAtrzSn desc")
    List<InformalSanction> searchListed(@Param("userId") String userId, @Param("delegators") Collection<String> delegators,
            @Param("aprvYns") Collection<String> aprvYns, @Param("keyword") String keyword, Limit limit);

    @Query("select s from InformalSanction s where " + SUBMITTED + LIST_FILTER)
    Page<InformalSanction> findSubmitted(@Param("userId") String aplcntId,
            @Param("keyword") String keyword, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd,
            @Param("status") String status, Pageable pageable);

    @Query("select s from InformalSanction s where s.aprvYn = 'A' and " + MY_TURN + LIST_FILTER)
    Page<InformalSanction> findPending(@Param("userId") String aprvrId,
            @Param("keyword") String keyword, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd,
            @Param("status") String status, Pageable pageable);

    @Query("select s from InformalSanction s where " + PENDING_WITH_SUBSTITUTION + LIST_FILTER)
    Page<InformalSanction> findPendingWithSubstitution(@Param("userId") String aprvrId,
            @Param("delegators") Collection<String> delegators,
            @Param("keyword") String keyword, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd,
            @Param("status") String status, Pageable pageable);

    @Query("select count(s) from InformalSanction s where " + PENDING_WITH_SUBSTITUTION)
    long countPendingWithSubstitution(@Param("userId") String aprvrId,
            @Param("delegators") Collection<String> delegators);

    @Query("select s from InformalSanction s where " + PROCESSED + PROCESSED_LIST_FILTER)
    Page<InformalSanction> findProcessed(@Param("userId") String aprvrId,
            @Param("aprvYns") Collection<String> aprvYns,
            @Param("keyword") String keyword, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd,
            @Param("status") String status, Pageable pageable);

    @Query("select s from InformalSanction s where " + REFERENCED + LIST_FILTER)
    Page<InformalSanction> findReferenced(@Param("userId") String userId,
            @Param("keyword") String keyword, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd,
            @Param("status") String status, Pageable pageable);

    /**
     * 상세 열람의 관문 — 신청자, 어느 차수든 결재선에 든 사람, 참조자만 문서를 찾는다. 참조자는 차수·상태 조건 없이
     * 통과한다(한 번 지정되면 그 문서를 계속 읽는다). 그 밖의 사람에게는 문서가 없는 것과 같다(404, 존재를 드러내지 않는다).
     */
    @Query("SELECT s FROM InformalSanction s WHERE s.ifmlAtrzSn = :id "
            + "AND (s.aplcntId = :participantId OR EXISTS (SELECT d.id FROM InformalSanctionDetail d "
            + "WHERE d.id.ifmlAtrzSn = s.ifmlAtrzSn AND (d.id.userId = :participantId OR d.sbtAprvrId = :participantId)) "
            + "OR EXISTS (SELECT r.id FROM InformalSanctionReference r "
            + "WHERE r.id.ifmlAtrzSn = s.ifmlAtrzSn AND r.id.userId = :participantId))")
    Optional<InformalSanction> findByIdAndParticipant(
            @Param("id") Long id,
            @Param("participantId") String participantId);

    /** 결재선 제안의 원천 — 내가 올린 최근 문서. 수가 적어 페이지 대신 상한으로 자른다. */
    List<InformalSanction> findTop40ByAplcntIdOrderByIfmlAtrzSnDesc(String aplcntId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from InformalSanction s where s.ifmlAtrzSn = :id")
    Optional<InformalSanction> findByIdForUpdate(@Param("id") Long id);

    @Query("select count(s) from InformalSanction s where s.aprvYn = 'A' and exists "
            + "(select d.id from InformalSanctionDetail d where d.id.ifmlAtrzSn = s.ifmlAtrzSn "
            + "and d.id.atrzCycl = s.atrzCycl and d.id.userId = :aprvrId and d.aprvYn = 'A')")
    long countPending(@Param("aprvrId") String aprvrId);
}
