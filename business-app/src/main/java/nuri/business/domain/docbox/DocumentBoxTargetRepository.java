package nuri.business.domain.docbox;

import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentBoxTargetRepository extends JpaRepository<DocumentBoxTarget, Long> {

    /**
     * 나를 가리키는 대상인가. 목록·상세·검색·내려받기가 모두 이 조건으로 판정한다. 부서는 지금 바로 속한 부서만 본다. 첨부 열람
     * ({@code AttachmentSource.DOCUMENT})의 SQL 도 같은 조건이다.
     */
    String MINE = "(t.trgtSeCd = 'ALL' OR t.userInsdIdntfr = :me OR t.ognzId = (SELECT self.ognzId FROM User self WHERE self.esntlId = :me))";

    /** 내게 열린 대상의 권한 구분. 비어 있으면 볼 수 없다. */
    @Query("SELECT DISTINCT t.authrtSeCd FROM DocumentBoxTarget t WHERE t.docBoxSn = :docBoxSn AND " + MINE)
    List<String> findAccess(@Param("docBoxSn") Long docBoxSn, @Param("me") String me);

    List<DocumentBoxTarget> findByDocBoxSnOrderByDocBoxTrgtSnAsc(Long docBoxSn);

    /** 대상과 지금의 이름. */
    record Line(String trgtSeCd, String ognzId, String userInsdIdntfr, String authrtSeCd, String ognzNm, String userNm, String userOgnzNm) {
    }

    @Query("SELECT new nuri.business.domain.docbox.DocumentBoxTargetRepository$Line(t.trgtSeCd, t.ognzId, t.userInsdIdntfr, t.authrtSeCd, o.ognzNm, u.userNm, "
            + "uo.ognzNm) FROM DocumentBoxTarget t LEFT JOIN OrganizationManage o ON o.ognzId = t.ognzId LEFT JOIN User u ON u.esntlId = t.userInsdIdntfr "
            + "LEFT JOIN OrganizationManage uo ON uo.ognzId = u.ognzId WHERE t.docBoxSn = :docBoxSn ORDER BY t.trgtSeCd ASC, t.docBoxTrgtSn ASC")
    List<Line> findLines(@Param("docBoxSn") Long docBoxSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM DocumentBoxTarget t WHERE t.docBoxSn = :docBoxSn")
    int removeAll(@Param("docBoxSn") Long docBoxSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM DocumentBoxTarget t WHERE t.userInsdIdntfr IN :esntlIds")
    int removeUsers(@Param("esntlIds") Collection<String> esntlIds);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM DocumentBoxTarget t WHERE t.ognzId = :ognzId")
    int removeDepartment(@Param("ognzId") String ognzId);
}
