package nuri.business.domain.group;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface GroupManageRepository extends JpaRepository<GroupManage, String>, GroupManageRepositoryCustom {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT g FROM GroupManage g WHERE g.groupId = :groupId")
    Optional<GroupManage> findByIdForUpdate(@Param("groupId") String groupId);

    /** 다중 삭제 시 부모 행을 ID 오름차순으로 먼저 잠가 교착과 참조 해제·삭제 사이의 경합을 막는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT g FROM GroupManage g WHERE g.groupId IN :groupIds ORDER BY g.groupId ASC")
    List<GroupManage> findAllByGroupIdInOrderByGroupIdAscForUpdate(@Param("groupIds") List<String> groupIds);

    /** 이름의 앞부분으로 찾는다. 검색어는 {@link nuri.foundation.core.util.LikePatterns#literal} 로 바꾼 값이다. */
    @Query("SELECT g FROM GroupManage g WHERE LOWER(g.groupNm) LIKE LOWER(CONCAT(:searchKeyword, '%')) ESCAPE '!'")
    Page<GroupManage> searchByKeyword(@Param("searchKeyword") String searchKeyword, Pageable pageable);

    /** {@link #searchByKeyword} 와 같은 조건의 건수. */
    @Query("SELECT COUNT(g) FROM GroupManage g WHERE LOWER(g.groupNm) LIKE LOWER(CONCAT(:searchKeyword, '%')) ESCAPE '!'")
    long countByKeyword(@Param("searchKeyword") String searchKeyword);
}
