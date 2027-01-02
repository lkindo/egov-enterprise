package nuri.business.domain.docbox;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface StoredDocumentRepository extends JpaRepository<StoredDocument, Long> {

    /** 문서가 놓인 문서함. 문서함을 잠그기 전에 읽는다 — 엔티티로 읽으면 잠근 뒤에도 옛 값이 남는다. */
    @Query("SELECT d.docBoxSn FROM StoredDocument d WHERE d.kpngDocSn = :kpngDocSn")
    Optional<Long> findDocBoxSn(@Param("kpngDocSn") Long kpngDocSn);

    /** 목록 한 줄과 그 문서의 마지막 버전. */
    record Row(Long kpngDocSn, Integer version, String docTtl, Long docBoxSn, String docBoxNm, Long docFldrSn, String fldrNm, Long upDocFldrSn, int verSeq, String orgnlFileNm,
               Long fileSz, Long atchFileSn, String uploaderNm, LocalDateTime uploadedDt, LocalDateTime delDt) {
    }

    String WHERE_LISTED = " WHERE (:docBoxSn IS NULL OR d.docBoxSn = :docBoxSn) AND (:docFldrSn IS NULL OR d.docFldrSn = :docFldrSn) "
            + "AND ((:trash = TRUE AND d.delDt IS NOT NULL) OR (:trash = FALSE AND d.delDt IS NULL)) "
            + "AND EXISTS (SELECT 1 FROM DocumentBoxTarget t WHERE t.docBoxSn = d.docBoxSn AND (:trash = FALSE OR t.authrtSeCd = 'WRITE') AND "
            + DocumentBoxTargetRepository.MINE + ") AND (:pattern IS NULL OR d.docTtl ILIKE :pattern ESCAPE '!')";

    /** 볼 수 있는 문서함의 문서. 휴지통은 쓰기 대상에게만 보인다. */
    @Query(value = "SELECT new nuri.business.domain.docbox.StoredDocumentRepository$Row(d.kpngDocSn, d.version, d.docTtl, d.docBoxSn, b.docBoxNm, d.docFldrSn, "
            + "f.fldrNm, f.upDocFldrSn, d.verSeq, v.orgnlFileNm, v.fileSz, v.atchFileSn, w.userNm, v.crtDt, d.delDt) "
            + "FROM StoredDocument d JOIN DocumentBox b ON b.docBoxSn = d.docBoxSn JOIN DocumentFolder f ON f.docFldrSn = d.docFldrSn "
            + "JOIN DocumentVersion v ON v.kpngDocSn = d.kpngDocSn AND v.verSeq = d.verSeq LEFT JOIN User w ON w.esntlId = v.userInsdIdntfr"
            + WHERE_LISTED,
            countQuery = "SELECT count(d) FROM StoredDocument d" + WHERE_LISTED)
    Page<Row> search(@Param("me") String me, @Param("docBoxSn") Long docBoxSn, @Param("docFldrSn") Long docFldrSn, @Param("trash") boolean trash,
                     @Param("pattern") String pattern, Pageable pageable);

    boolean existsByDocBoxSn(Long docBoxSn);

    boolean existsByDocFldrSnAndDelDtIsNull(Long docFldrSn);

    /** 폴더를 지우기 전에 그 폴더에서 휴지통으로 간 문서를 맨 위 폴더로 옮긴다. 벌크 갱신은 버전과 감사 열을 채우지 않으므로 함께 쓴다. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE StoredDocument d SET d.docFldrSn = :rootSn, d.version = d.version + 1, d.lastMdfrId = :actorLoginId, d.mdfcnDt = :now "
            + "WHERE d.docFldrSn = :docFldrSn AND d.delDt IS NOT NULL")
    int moveTrashToRoot(@Param("docFldrSn") Long docFldrSn, @Param("rootSn") Long rootSn, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);

    /** 휴지통에서 기한이 지난 문서. */
    @Query("SELECT d.kpngDocSn FROM StoredDocument d WHERE d.delDt < :before AND d.kpngDocSn > :afterSn ORDER BY d.kpngDocSn ASC")
    List<Long> findExpired(@Param("before") LocalDateTime before, @Param("afterSn") Long afterSn, Limit limit);
}
