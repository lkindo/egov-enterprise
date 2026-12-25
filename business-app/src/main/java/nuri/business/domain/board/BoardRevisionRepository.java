package nuri.business.domain.board;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

/** 글의 수정 이력(ADR-0077). 이 저장소는 누가 볼 수 있는지 판정하지 않는다 — 호출부가 먼저 판정한다. */
public interface BoardRevisionRepository extends JpaRepository<BoardRevision, Long> {

    String ROW = "SELECT new nuri.business.domain.board.BoardRevisionRow(r.pstRvsnSn, r.pstTtl, u.userNm, r.crtDt) "
            + "FROM BoardRevision r LEFT JOIN User u ON u.esntlId = r.chgUserIdntfr WHERE r.pstSn = :pstSn ";

    /** 한 글의 모든 이력. 글의 작성자에게만 준다. */
    @Query(ROW + "ORDER BY r.pstRvsnSn DESC")
    List<BoardRevisionRow> findAllRows(@Param("pstSn") Long pstSn);

    /** 한 글에서 그 사람이 고친 이력만. */
    @Query(ROW + "AND r.chgUserIdntfr = :editor ORDER BY r.pstRvsnSn DESC")
    List<BoardRevisionRow> findRowsEditedBy(@Param("pstSn") Long pstSn, @Param("editor") String editor);

    Optional<BoardRevision> findByPstRvsnSnAndPstSn(Long pstRvsnSn, Long pstSn);

    @Query("SELECT r.pstRvsnSn FROM BoardRevision r WHERE r.pstSn = :pstSn ORDER BY r.pstRvsnSn DESC")
    List<Long> findIdsNewestFirst(@Param("pstSn") Long pstSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM BoardRevision r WHERE r.pstRvsnSn IN :ids")
    int deleteByIds(@Param("ids") Collection<Long> ids);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM BoardRevision r WHERE r.pstSn = :pstSn")
    int deleteByPost(@Param("pstSn") Long pstSn);

    /** 그 사람들이 쓴 글의 이력. 작성자를 시스템 계정으로 옮기기 전에 부른다. */
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM BoardRevision r WHERE r.pstSn IN (SELECT b.pstSn FROM Board b WHERE b.userId IN :authors)")
    int deleteByPostAuthorIn(@Param("authors") Collection<String> authors);
}
