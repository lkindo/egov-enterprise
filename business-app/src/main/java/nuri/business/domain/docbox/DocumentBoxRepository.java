package nuri.business.domain.docbox;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentBoxRepository extends JpaRepository<DocumentBox, Long>, DocumentBoxRepositoryCustom {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT b FROM DocumentBox b WHERE b.docBoxSn = :docBoxSn")
    Optional<DocumentBox> findByIdForUpdate(@Param("docBoxSn") Long docBoxSn);

    Optional<DocumentBox> findByDocBoxNm(String docBoxNm);

    /** 휴지통을 포함해 쓰는 양. */
    String USED = "(SELECT COALESCE(SUM(v.fileSz), 0) FROM DocumentVersion v JOIN StoredDocument s ON s.kpngDocSn = v.kpngDocSn WHERE s.docBoxSn = b.docBoxSn)";

    /** @param writes 내게 쓰기를 여는 대상의 수. 0 이면 읽기만 한다 */
    record Row(Long docBoxSn, String docBoxNm, String docBoxExpln, String useYn, Long limSz, Long usedSz, long documents, long writes) {
    }

    /** @param docBoxSn 비우면 볼 수 있는 문서함 모두 */
    @Query("SELECT new nuri.business.domain.docbox.DocumentBoxRepository$Row(b.docBoxSn, b.docBoxNm, b.docBoxExpln, b.useYn, b.limSz, " + USED + ", "
            + "(SELECT count(d) FROM StoredDocument d WHERE d.docBoxSn = b.docBoxSn AND d.delDt IS NULL), "
            + "(SELECT count(t) FROM DocumentBoxTarget t WHERE t.docBoxSn = b.docBoxSn AND t.authrtSeCd = 'WRITE' AND " + DocumentBoxTargetRepository.MINE + ")) "
            + "FROM DocumentBox b WHERE (:docBoxSn IS NULL OR b.docBoxSn = :docBoxSn) AND EXISTS (SELECT 1 FROM DocumentBoxTarget t WHERE t.docBoxSn = b.docBoxSn AND " + DocumentBoxTargetRepository.MINE + ") "
            + "ORDER BY b.docBoxNm ASC, b.docBoxSn ASC")
    List<Row> findReadable(@Param("me") String me, @Param("docBoxSn") Long docBoxSn);

    /** @param documents 휴지통에 있는 문서까지의 수 */
    record AdminRow(Long docBoxSn, String docBoxNm, String useYn, Long limSz, Long usedSz, long documents, long targets) {
    }

    @Query(value = "SELECT new nuri.business.domain.docbox.DocumentBoxRepository$AdminRow(b.docBoxSn, b.docBoxNm, b.useYn, b.limSz, " + USED + ", "
            + "(SELECT count(d) FROM StoredDocument d WHERE d.docBoxSn = b.docBoxSn), (SELECT count(t) FROM DocumentBoxTarget t WHERE t.docBoxSn = b.docBoxSn)) "
            + "FROM DocumentBox b ORDER BY b.docBoxNm ASC, b.docBoxSn ASC",
            countQuery = "SELECT count(b) FROM DocumentBox b")
    Page<AdminRow> findForAdmin(Pageable pageable);

    @Query("SELECT COALESCE(SUM(v.fileSz), 0) FROM DocumentVersion v JOIN StoredDocument s ON s.kpngDocSn = v.kpngDocSn WHERE s.docBoxSn = :docBoxSn")
    long usedBytes(@Param("docBoxSn") Long docBoxSn);
}
