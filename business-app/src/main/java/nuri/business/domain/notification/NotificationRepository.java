package nuri.business.domain.notification;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface NotificationRepository extends JpaRepository<Notification, Long> {

    /** 수신자 범위·검색·읽음·분류 공통 조건. 검색어는 호출부에서 소문자화·{@code !} 이스케이프한 {@code %…%} 패턴으로 넘긴다. */
    String RECEIVER_SEARCH_WHERE = "WHERE n.rcvrId = :rcvrId "
            + "AND (:keywordPattern IS NULL OR LOWER(n.notiTtlNm) LIKE :keywordPattern ESCAPE '!' "
            + "OR LOWER(n.notiCn) LIKE :keywordPattern ESCAPE '!') "
            + "AND (:readYn IS NULL OR n.readYn = :readYn) "
            + "AND (:anyKind = TRUE OR n.notiSeCd IN :notiSeCds) ";

    /** {@code anyKind} 가 거짓이면 {@code notiSeCds} 의 종류만 찾는다. 최신순({@code ix_tb_user_noti_rcvr_crt_dt}). */
    @Query("SELECT n FROM Notification n " + RECEIVER_SEARCH_WHERE
            + "ORDER BY n.crtDt DESC, n.notiSn DESC")
    Page<Notification> searchNotificationsByReceiver(
            @Param("rcvrId") String rcvrId,
            @Param("keywordPattern") String keywordPattern,
            @Param("readYn") String readYn,
            @Param("anyKind") boolean anyKind,
            @Param("notiSeCds") List<String> notiSeCds,
            Pageable pageable);

    /** 오래된순 정렬 — {@code ix_tb_user_noti_rcvr_crt_dt (rcvr_id, crt_dt DESC, noti_sn DESC)} 역방향 스캔. */
    @Query("SELECT n FROM Notification n " + RECEIVER_SEARCH_WHERE
            + "ORDER BY n.crtDt ASC, n.notiSn ASC")
    Page<Notification> searchNotificationsByReceiverOldestFirst(
            @Param("rcvrId") String rcvrId,
            @Param("keywordPattern") String keywordPattern,
            @Param("readYn") String readYn,
            @Param("anyKind") boolean anyKind,
            @Param("notiSeCds") List<String> notiSeCds,
            Pageable pageable);

    Optional<Notification> findByNotiSnAndRcvrId(Long notiSn, String rcvrId);

    long countByRcvrIdAndReadYn(String rcvrId, String readYn);

    /**
     * [2026-09-26 DIP B4 P2] 받은 알림 전체 읽음 — 화면이 불러온 페이지가 아니라 서버의 미읽음 전부를 한 번에 옮긴다.
     * 종전에는 화면이 불러온 10건만 한 건씩 읽음 처리해, 나머지 미읽음은 남았다.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("UPDATE Notification n SET n.readYn = 'Y' WHERE n.rcvrId = :rcvrId AND n.readYn = 'N'")
    int markAllAsReadByReceiver(@Param("rcvrId") String rcvrId);

    // [V2_12 결속] 사용자 삭제 시 수신 알림 일괄 정리 (fk_tb_user_noti_tb_user_info NO ACTION)
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM Notification n WHERE n.rcvrId IN :rcvrIds")
    int deleteByRcvrIdIn(@Param("rcvrIds") List<String> rcvrIds);

    @Query("SELECT n.notiSn FROM Notification n WHERE n.readYn = 'Y' AND n.crtDt < :cutoff "
            + "AND (:afterId IS NULL OR n.notiSn > :afterId) ORDER BY n.notiSn")
    List<Long> findExpiredReadIds(@Param("cutoff") LocalDateTime cutoff, @Param("afterId") Long afterId, Pageable page);

    /** 선택과 삭제 사이에 데이터가 바뀌어도 현재 읽은 만료 알림만 삭제한다. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM Notification n WHERE n.notiSn IN :ids AND n.readYn = 'Y' AND n.crtDt < :cutoff")
    int deleteExpiredReadByIds(@Param("ids") List<Long> ids, @Param("cutoff") LocalDateTime cutoff);
}
