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

    @Query("SELECT g FROM GroupManage g WHERE g.groupNm LIKE CONCAT(:searchKeyword, '%')")
    Page<GroupManage> searchByKeyword(@Param("searchKeyword") String searchKeyword, Pageable pageable);

    @Query("SELECT COUNT(g) FROM GroupManage g WHERE g.groupNm LIKE CONCAT(:searchKeyword, '%')")
    long countByKeyword(@Param("searchKeyword") String searchKeyword);
}
