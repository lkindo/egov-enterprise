package nuri.business.domain.user.repository;

import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.user.entity.UserAbsencePeriod;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface UserAbsencePeriodRepository extends JpaRepository<UserAbsencePeriod, Long> {

    boolean existsByBssDocNo(String bssDocNo);

    Optional<UserAbsencePeriod> findByBssDocNo(String bssDocNo);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from UserAbsencePeriod p where p.bssDocNo = :bssDocNo")
    Optional<UserAbsencePeriod> findByBssDocNoForUpdate(@Param("bssDocNo") String bssDocNo);

    /** 취소하지 않은 기간이 이 날(yyyyMMdd)을 포함하는 사용자. */
    @Query("select distinct p.userId from UserAbsencePeriod p where p.userId in :userIds and p.rtrcnDt is null"
            + " and p.absnBgngYmd <= :ymd and p.absnEndYmd >= :ymd")
    List<String> findUserIdsAbsentOn(@Param("userIds") Collection<String> userIds, @Param("ymd") String ymd);

    /** 이 날을 포함하는 이 사용자의 취소하지 않은 기간. 번호 순으로 잠근다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from UserAbsencePeriod p where p.userId = :userId and p.rtrcnDt is null"
            + " and p.absnBgngYmd <= :ymd and p.absnEndYmd >= :ymd order by p.absnPrdSn")
    List<UserAbsencePeriod> findOnForUpdate(@Param("userId") String userId, @Param("ymd") String ymd);

    /** 사용자 행을 지우기 전에 그 사람의 기간을 지운다(외래키가 막는다). */
    @Modifying(flushAutomatically = true)
    @Query("delete from UserAbsencePeriod p where p.userId in :esntlIds")
    int deleteByUserIds(@Param("esntlIds") Collection<String> esntlIds);
}
