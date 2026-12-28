package nuri.business.domain.docbox;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentFolderRepository extends JpaRepository<DocumentFolder, Long> {

    /** @param documents 휴지통에 있는 문서는 세지 않는다 */
    record Row(Long docFldrSn, Integer version, Long upDocFldrSn, String fldrNm, int fldrDpth, long documents) {
    }

    @Query("SELECT new nuri.business.domain.docbox.DocumentFolderRepository$Row(f.docFldrSn, f.version, f.upDocFldrSn, f.fldrNm, f.fldrDpth, "
            + "(SELECT count(d) FROM StoredDocument d WHERE d.docFldrSn = f.docFldrSn AND d.delDt IS NULL)) FROM DocumentFolder f "
            + "WHERE f.docBoxSn = :docBoxSn ORDER BY f.fldrDpth ASC, f.fldrNm ASC, f.docFldrSn ASC")
    List<Row> findRows(@Param("docBoxSn") Long docBoxSn);

    Optional<DocumentFolder> findByDocFldrSnAndDocBoxSn(Long docFldrSn, Long docBoxSn);

    /** 폴더가 속한 문서함. 잠그기 전에 읽는다. */
    @Query("SELECT f.docBoxSn FROM DocumentFolder f WHERE f.docFldrSn = :docFldrSn")
    Optional<Long> findDocBoxSn(@Param("docFldrSn") Long docFldrSn);

    Optional<DocumentFolder> findByDocBoxSnAndUpDocFldrSnIsNull(Long docBoxSn);

    boolean existsByUpDocFldrSn(Long upDocFldrSn);

    Optional<DocumentFolder> findByUpDocFldrSnAndFldrNm(Long upDocFldrSn, String fldrNm);

    long countByDocBoxSn(Long docBoxSn);

    /** 문서함을 지울 때 깊은 폴더부터 지운다. */
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM DocumentFolder f WHERE f.docBoxSn = :docBoxSn AND f.fldrDpth = :depth")
    int removeAt(@Param("docBoxSn") Long docBoxSn, @Param("depth") int depth);
}
