package nuri.business.domain.cms;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

public interface CmsContentFileRepository extends JpaRepository<CmsContentFile, Long> {

    Optional<CmsContentFile> findByAtchFileSn(Long atchFileSn);

    List<CmsContentFile> findByContsSnAndAtchFileSnIn(Long contsSn, Collection<Long> atchFileSns);

    /** 페이지에 귀속된 첨부 전체. 미사용 첨부 정리와 페이지 삭제·파기가 쓴다(ADR-0042). */
    List<CmsContentFile> findByContsSn(Long contsSn);

    @org.springframework.data.jpa.repository.Query(
            "SELECT f.atchFileSn FROM CmsContentFile f WHERE f.contsSn = :contsSn AND f.atchFileSn IS NOT NULL")
    List<Long> findAttachmentIdsByContsSn(@org.springframework.data.repository.query.Param("contsSn") Long contsSn);

    @org.springframework.data.jpa.repository.Query("""
            SELECT f.atchFileSn FROM CmsContentFile f
            WHERE f.contsSn = :contsSn
              AND f.atchFileSn IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1 FROM CmsContentRevisionFile rf
                  WHERE rf.id.contsFileSn = f.contsFileSn
              )
            """)
    List<Long> findRevisionUnreferencedAttachmentIds(
            @org.springframework.data.repository.query.Param("contsSn") Long contsSn);

    @org.springframework.data.jpa.repository.Query("""
            SELECT f.atchFileSn FROM CmsContentFile f
            WHERE f.contsSn = :contsSn
              AND f.atchFileSn IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1 FROM CmsContentRevisionFile rf
                  WHERE rf.id.contsFileSn = f.contsFileSn
                    AND rf.id.contsRvsnSn <> :excludedRvsnSn
              )
            """)
    List<Long> findAttachmentIdsUnusedOutsideRevision(
            @org.springframework.data.repository.query.Param("contsSn") Long contsSn,
            @org.springframework.data.repository.query.Param("excludedRvsnSn") Long excludedRvsnSn);
}
