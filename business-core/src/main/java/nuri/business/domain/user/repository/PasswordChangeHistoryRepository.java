package nuri.business.domain.user.repository;

import nuri.business.domain.user.entity.PasswordChangeHistory;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

/** 비밀번호 변경 이력(V2_166). 사용자를 지우면 DB 가 함께 지운다(ON DELETE CASCADE). */
public interface PasswordChangeHistoryRepository extends JpaRepository<PasswordChangeHistory, Long> {

    /** 한 사용자의 이력을 최근 것부터 읽는다(ix_tb_pswd_chg_hstry_user_insd_idntfr). */
    List<PasswordChangeHistory> findByUserInsdIdntfrOrderByPswdChgHstrySnDesc(String userInsdIdntfr, Pageable pageable);

    /**
     * 한 사용자의 이력 가운데 {@code keepFrom} 보다 오래된 행을 지운다. 영속성 컨텍스트를 비우지 않는다 — 같은 트랜잭션에서 고친
     * 사용자 행(새 비밀번호)이 떨어져 나가 저장되지 않는다.
     */
    @Modifying(flushAutomatically = true)
    @Query("delete from PasswordChangeHistory h where h.userInsdIdntfr = :esntlId and h.pswdChgHstrySn < :keepFrom")
    int deleteOlderThan(@Param("esntlId") String esntlId, @Param("keepFrom") Long keepFrom);
}
