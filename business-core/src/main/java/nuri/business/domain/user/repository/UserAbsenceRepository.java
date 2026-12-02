package nuri.business.domain.user.repository;

import nuri.business.domain.user.entity.UserAbsence;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;

@Repository
public interface UserAbsenceRepository extends JpaRepository<UserAbsence, String> {

    /**
     * 이 날(yyyyMMdd) 나에게 결재를 맡긴 사람(esntlId) — 부재 중이고 기간 안이며 대리결재자가 나인 행이다(V2_151).
     * 날짜는 같은 형식의 문자열이라 사전순 비교가 날짜 비교와 같다.
     */
    @Query("select a.userId from UserAbsence a where a.userAbsnYn = 'Y' and a.sbtAprvrId = :delegate"
            + " and a.absnBgngYmd <= :ymd and a.absnEndYmd >= :ymd")
    List<String> findDelegatorsOn(@Param("delegate") String delegate, @Param("ymd") String ymd);

    /**
     * 기간이 겹치는 대리결재 — 이 사람에게 결재를 맡긴 부재 행 중 [from, to] 와 하루라도 겹치는 것(연쇄·순환 판정용).
     * {@code excludedUserId} 의 행은 뺀다(고치는 중인 자기 행).
     */
    @Query("select a from UserAbsence a where a.userAbsnYn = 'Y' and a.sbtAprvrId = :delegate"
            + " and a.userId <> :excludedUserId and a.absnBgngYmd <= :toYmd and a.absnEndYmd >= :fromYmd")
    List<UserAbsence> findOverlappingDelegationsTo(@Param("delegate") String delegate,
            @Param("excludedUserId") String excludedUserId, @Param("fromYmd") String fromYmd, @Param("toYmd") String toYmd);

    /**
     * 차례인 결재자 목록 중 오늘(yyyyMMdd) 부재 중이며 대리결재자를 지정한 행의 대리결재자 ID 목록을 조회한다.
     */
    @Query("select a.sbtAprvrId from UserAbsence a where a.userAbsnYn = 'Y' and a.userId in :userIds"
            + " and a.absnBgngYmd <= :ymd and a.absnEndYmd >= :ymd"
            + " and a.sbtAprvrId is not null and trim(a.sbtAprvrId) <> ''")
    List<String> findActiveDelegatesFor(@Param("userIds") java.util.Collection<String> userIds,
            @Param("ymd") String ymd);

    /**
     * 삭제되는 사용자를 대리결재자로 지정한 다른 사용자의 대리결재자({@code sbtAprvrId})만 비운다.
     * {@code ck_tb_user_absn_sbt_aprvr_period} 제약({@code sbt_aprvr_id IS NULL OR (...)})은 기간을
     * 남겨도 충족되므로, 타인의 기간 있는 부재가 무기한 부재로 바뀌지 않게 부재 여부와 기간은 유지한다.
     */
    @Modifying(flushAutomatically = true)
    @Query("update UserAbsence a set a.sbtAprvrId = null where a.sbtAprvrId in :esntlIds")
    int clearDelegationsBySubstituteIds(@Param("esntlIds") Collection<String> esntlIds);
}
