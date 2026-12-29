package nuri.business.domain.docbox;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentVersionRepository extends JpaRepository<DocumentVersion, DocumentVersionId> {

    record Line(int verSeq, String orgnlFileNm, Long fileSz, Long atchFileSn, String chgCn, String uploaderNm, LocalDateTime uploadedDt) {
    }

    @Query("SELECT new nuri.business.domain.docbox.DocumentVersionRepository$Line(v.verSeq, v.orgnlFileNm, v.fileSz, v.atchFileSn, v.chgCn, u.userNm, v.crtDt) "
            + "FROM DocumentVersion v LEFT JOIN User u ON u.esntlId = v.userInsdIdntfr WHERE v.kpngDocSn = :kpngDocSn ORDER BY v.verSeq DESC")
    List<Line> findLines(@Param("kpngDocSn") Long kpngDocSn);

    @Query("SELECT v.atchFileSn FROM DocumentVersion v WHERE v.kpngDocSn = :kpngDocSn ORDER BY v.atchFileSn ASC")
    List<Long> findFiles(@Param("kpngDocSn") Long kpngDocSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM DocumentVersion v WHERE v.kpngDocSn = :kpngDocSn")
    int removeAll(@Param("kpngDocSn") Long kpngDocSn);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE DocumentVersion v SET v.userInsdIdntfr = null, v.lastMdfrId = :actorLoginId, v.mdfcnDt = :now WHERE v.userInsdIdntfr IN :esntlIds")
    int releaseUploaders(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
