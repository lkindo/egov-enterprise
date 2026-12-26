package nuri.business.domain.scrap;

import org.jspecify.annotations.Nullable;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;

@Repository
public interface ScrapRepository extends JpaRepository<Scrap, Long> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from Scrap s where s.scrapSn = :scrapSn")
    Optional<Scrap> findByIdForUpdate(@Param("scrapSn") Long scrapSn);

    /**
     * 한 사용자의 보관함 목록 — 최근 스크랩이 먼저다(2026-11-16). 종전에는 정렬 없이 쪽을 나눠(컨트롤러는 요청 정렬을 받지 않는다)
     * DB 가 돌려주는 순서가 쪽마다 달라질 수 있었고, 쪽을 넘기면 같은 항목이 다시 나오거나 빠졌다. 일련번호는 유일해 순서가 하나로
     * 정해진다.
     */
    Page<Scrap> findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(String frstRgtrId, String useYn, Pageable pageable);

    @Query(value = "SELECT s FROM Scrap s WHERE s.frstRgtrId = :frstRgtrId AND s.useYn = :useYn "
            + "AND (:searchPattern IS NULL OR LOWER(s.scrapNm) LIKE :searchPattern ESCAPE '!' "
            + "OR LOWER(s.scrapUrl) LIKE :searchPattern ESCAPE '!' "
            + "OR LOWER(s.scrapExpln) LIKE :searchPattern ESCAPE '!') "
            + "ORDER BY s.scrapSn DESC",
           countQuery = "SELECT count(s) FROM Scrap s WHERE s.frstRgtrId = :frstRgtrId AND s.useYn = :useYn "
            + "AND (:searchPattern IS NULL OR LOWER(s.scrapNm) LIKE :searchPattern ESCAPE '!' "
            + "OR LOWER(s.scrapUrl) LIKE :searchPattern ESCAPE '!' "
            + "OR LOWER(s.scrapExpln) LIKE :searchPattern ESCAPE '!')")
    Page<Scrap> searchByOwnerAndUseYn(
            @Param("frstRgtrId") String frstRgtrId,
            @Param("useYn") String useYn,
            @Param("searchPattern") @Nullable String searchPattern,
            Pageable pageable);

    /**
     * 한 사용자가 같은 주소로 남긴 스크랩 — 사용 여부와 무관하다. DB 유일 제약
     * ({@code uk_tb_bbs_scrap_frst_rgtr_id_scrap_url})과 같은 범위라 보통 0~1건이지만, 제약을 적용하기 전의 DB 에
     * 중복이 남아 있어도 단건 조회 예외(500)로 죽지 않도록 목록으로 받는다.
     */
    List<Scrap> findByFrstRgtrIdAndScrapUrlOrderByScrapSnAsc(String frstRgtrId, String scrapUrl);

    /**
     * 비활성(use_yn='N') 중복 스크랩만 원자적으로 삭제한다. 동시 등록(POST)으로 이미 복원된 활성 행('Y')은 지우지 않도록
     * clearAutomatically=false 를 유지해 수정 대상 엔티티의 영속 상태를 보존한다.
     */
    @org.springframework.data.jpa.repository.Modifying(flushAutomatically = true, clearAutomatically = false)
    @Query("delete from Scrap s where s.scrapSn = :scrapSn and s.frstRgtrId = :owner and s.scrapUrl = :scrapUrl and s.useYn = 'N'")
    int deleteInactiveByIdAndOwnerAndUrl(
            @Param("scrapSn") Long scrapSn,
            @Param("owner") String owner,
            @Param("scrapUrl") String scrapUrl);
}
