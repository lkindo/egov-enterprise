package nuri.business.domain.mail;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * 발송메일 Repository
 */
public interface SentMailRepository extends JpaRepository<SentMail, Long>, SentMailRepositoryCustom {

    /**
     * 재발송 차지(2026-09-26 DIP B5 F7). 발신자 본인의 메일이 실패('F')했거나 대기('P')에 {@code stuckBefore} 전부터
     * 멈춰 있을 때만 대기로 되돌리고 발송 시각을 지금으로 바꾼다. 한 번의 UPDATE 라 두 번 누른 재발송은 하나만 이긴다 —
     * 진행 중인 대기 건을 다시 보내면 같은 메일이 두 번 나간다.
     *
     * @return 차지한 행 수(0 또는 1)
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update SentMail m set m.dsptchRsltCd = 'Q', m.dsptchDt = :now, m.mdfcnDt = :now, m.lastMdfrId = :loginId "
            + "where m.emlDsptchSn = :emlDsptchSn and m.frstRgtrId = :loginId "
            + "and (m.dsptchRsltCd = 'F' or (m.dsptchRsltCd = 'P' and (m.dsptchDt is null or m.dsptchDt < :stuckBefore)))")
    int claimForResend(@Param("emlDsptchSn") Long emlDsptchSn, @Param("loginId") String loginId,
            @Param("now") java.time.LocalDateTime now, @Param("stuckBefore") java.time.LocalDateTime stuckBefore);

    /**
     * Commit the claim before SMTP and bind {@code dsptchDt} to the claim instant;
     * another worker cannot send an uncertain P attempt again and queue lag cannot trip resend stuck detection.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update SentMail m set m.dsptchRsltCd = 'P', m.dsptchDt = :claimedAt, m.mdfcnDt = :claimedAt "
            + "where m.emlDsptchSn = :id and m.dsptchRsltCd = 'Q' and m.dsptchDt = :queuedAt")
    int claimQueued(@Param("id") Long id, @Param("queuedAt") java.time.LocalDateTime queuedAt,
            @Param("claimedAt") java.time.LocalDateTime claimedAt);

    /** A previous attempt's late result cannot replace the next manually accepted or reclaimed attempt. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update SentMail m set m.dsptchRsltCd = :result, m.mdfcnDt = CURRENT_TIMESTAMP where m.emlDsptchSn = :id "
            + "and m.dsptchRsltCd = 'P' and m.dsptchDt = :claimedAt")
    int recordResult(@Param("id") Long id, @Param("claimedAt") java.time.LocalDateTime claimedAt,
            @Param("result") String result);

    /**
     * 보존 정리 전용. 결과가 확정된(S·F) 발송 중 마지막 시도 시각({@code dsptch_dt}, 없으면 {@code crt_dt})이 cutoff 이전인
     * 것을 오래된 순으로 한 묶음 읽는다. 대기(Q)·결과 미확정(P)은 내구 작업이나 재발송이 아직 쓸 수 있어 읽지 않는다.
     * 첨부가 있는 발송도 읽지 않는다 — 이 행이 첨부의 개인 참조(SENT_MAIL)라서, 지우면 전체 파일 열람 관리자가 그 첨부를
     * 열 수 있게 된다. 첨부 처분이 정해질 때까지 행을 남긴다.
     */
    @Query("select m.emlDsptchSn from SentMail m where m.dsptchRsltCd in ('S', 'F') and m.atchFileSn is null "
            + "and coalesce(m.dsptchDt, m.crtDt) < :cutoff order by m.emlDsptchSn")
    java.util.List<Long> findFinishedIdsBefore(@Param("cutoff") java.time.LocalDateTime cutoff,
            org.springframework.data.domain.Pageable page);

    /**
     * 읽은 묶음을 지우되 같은 조건을 다시 본다 — 읽은 뒤 재발송({@link #claimForResend})으로 대기가 되어 시각이 바뀐 행은
     * 남긴다(그 발송의 내구 작업이 행을 찾지 못해 아무 일도 하지 않는 일을 막는다).
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from SentMail m where m.emlDsptchSn in :ids and m.dsptchRsltCd in ('S', 'F') "
            + "and m.atchFileSn is null and coalesce(m.dsptchDt, m.crtDt) < :cutoff")
    int deleteFinishedByIdIn(@Param("ids") java.util.Collection<Long> ids,
            @Param("cutoff") java.time.LocalDateTime cutoff);

    // Terminal callbacks share the managed DurableJob: clearing this context would detach its payload cleanup.
    @Modifying(flushAutomatically = true)
    @Query("update SentMail m set m.dsptchRsltCd = 'F', m.mdfcnDt = CURRENT_TIMESTAMP where m.emlDsptchSn = :id "
            + "and m.dsptchRsltCd = 'Q' and m.dsptchDt = :queuedAt")
    int failQueued(@Param("id") Long id, @Param("queuedAt") java.time.LocalDateTime queuedAt);
}
