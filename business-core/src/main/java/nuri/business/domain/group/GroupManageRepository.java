package nuri.business.domain.group;

import jakarta.persistence.LockModeType;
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

    @Query("SELECT g FROM GroupManage g WHERE g.groupNm LIKE CONCAT(:searchKeyword, '%')")
    Page<GroupManage> searchByKeyword(@Param("searchKeyword") String searchKeyword, Pageable pageable);

    @Query("SELECT COUNT(g) FROM GroupManage g WHERE g.groupNm LIKE CONCAT(:searchKeyword, '%')")
    long countByKeyword(@Param("searchKeyword") String searchKeyword);
}
