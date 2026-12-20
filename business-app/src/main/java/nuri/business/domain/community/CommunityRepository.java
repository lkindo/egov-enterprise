package nuri.business.domain.community;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.querydsl.QuerydslPredicateExecutor;

public interface CommunityRepository extends JpaRepository<Community, Long>, QuerydslPredicateExecutor<Community> {
    long countByTmpltId(String tmpltId);

    /**
     * 사용 중·정식 등록 여부만 영속성 컨텍스트에 엔티티를 싣지 않고 읽는다.
     * 운영자 판정에서 잠금 없는 findById 를 부르면 이후 findByIdForUpdate 와 L1 버전이 어긋나
     * 폐쇄 경합이 RESOURCE_IN_USE(C014) 대신 OptimisticLockingFailureException(C013) 으로 갈린다.
     */
    @org.springframework.data.jpa.repository.Query(
            "SELECT c.useYn AS useYn, c.regSeCd AS regSeCd FROM Community c WHERE c.cmntySn = :id")
    java.util.Optional<ActiveState> findActiveStateById(
            @org.springframework.data.repository.query.Param("id") Long id);

    interface ActiveState {
        String getUseYn();

        String getRegSeCd();
    }

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @org.springframework.data.jpa.repository.Query("SELECT c FROM Community c WHERE c.cmntySn = :id")
    java.util.Optional<Community> findByIdForUpdate(@org.springframework.data.repository.query.Param("id") Long id);
}
