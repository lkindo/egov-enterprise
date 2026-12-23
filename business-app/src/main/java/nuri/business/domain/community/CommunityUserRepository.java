package nuri.business.domain.community;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.data.querydsl.QuerydslPredicateExecutor;
import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;

public interface CommunityUserRepository
        extends JpaRepository<CommunityUser, CommunityUserId>, QuerydslPredicateExecutor<CommunityUser> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select cu from CommunityUser cu where cu.id = :id")
    Optional<CommunityUser> findByIdForUpdate(@Param("id") CommunityUserId id);

    List<CommunityUser> findByIdCmntySn(Long cmntySn);

    // 관리자 회원·가입 신청 목록. 정렬은 서비스가 Pageable 로 넘긴다.
    Page<CommunityUser> findByIdCmntySn(Long cmntySn, Pageable pageable);

    Page<CommunityUser> findByIdCmntySnAndMbrSttsCd(Long cmntySn, String mbrSttsCd, Pageable pageable);

    /** [2026-10-01 결정 20] 주어진 커뮤니티마다 한 상태의 회원 수 — 관리 목록 한 페이지를 한 번의 조회로 채운다. */
    @Query("select cu.id.cmntySn as cmntySn, count(cu) as cnt from CommunityUser cu"
            + " where cu.mbrSttsCd = :status and cu.id.cmntySn in :cmntySns group by cu.id.cmntySn")
    List<StatusCount> countByStatusForCommunities(@Param("status") String status,
            @Param("cmntySns") java.util.Collection<Long> cmntySns);

    interface StatusCount {
        Long getCmntySn();

        long getCnt();
    }

    /**
     * 운영자 여부만 스칼라로 판정한다 — 엔티티를 1차 캐시에 올리지 않아 이어지는 {@link #findByIdForUpdate} 가
     * 동시 커밋된 최신 회원 상태(탈퇴·해제)를 그대로 읽도록 보장한다.
     */
    @Query("select (count(cu) > 0) from CommunityUser cu"
            + " where cu.id.cmntySn = :cmntySn and cu.id.userId = :userId"
            + " and cu.mbrSttsCd = 'P' and cu.mngrYn = 'Y'")
    boolean existsActiveOperator(@Param("cmntySn") Long cmntySn, @Param("userId") String userId);

    /** [GAP-CMTY-001] 그 커뮤니티의 운영자 수 — 승인 회원(P)이면서 mngrYn='Y'. 서비스가 커뮤니티 행을 잠근 뒤 센다. */
    @Query("select count(cu) from CommunityUser cu where cu.id.cmntySn = :cmntySn and cu.mbrSttsCd = 'P' and cu.mngrYn = 'Y'")
    long countOperators(@Param("cmntySn") Long cmntySn);

    /** [GAP-CMTY-001] 그 커뮤니티의 운영자 esntlId — 가입 신청 알림 수신자. */
    @Query("select cu.id.userId from CommunityUser cu where cu.id.cmntySn = :cmntySn and cu.mbrSttsCd = 'P' and cu.mngrYn = 'Y'"
            + " order by cu.id.userId")
    List<String> findOperatorIds(@Param("cmntySn") Long cmntySn);

    /** 사용자가 승인 회원({@code P})으로 속해 있고 활성·정식 등록({@code useYn='Y'}, {@code regSeCd='REGC01'})인 커뮤니티 ID 집합. */
    @Query("select cu.id.cmntySn from CommunityUser cu, Community cm"
            + " where cu.id.userId = :userId and cu.mbrSttsCd = 'P'"
            + " and cm.cmntySn = cu.id.cmntySn and cm.useYn = 'Y' and cm.regSeCd = 'REGC01'")
    java.util.Set<Long> findAccessibleCommunityIds(@Param("userId") String userId);

    // [V2_13 결속] 사용자 삭제 시 커뮤니티 멤버십 벌크 정리 (fk_tb_cmnty_user_map_tb_user_info NO ACTION)
    // clearAutomatically 를 생략해 같은 트랜잭션의 부모 User 삭제 흐름 영속성 컨텍스트를 보존한다.
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM CommunityUser cu WHERE cu.id.userId IN :userIds")
    void deleteByIdUserIdIn(@Param("userIds") List<String> userIds);
}
