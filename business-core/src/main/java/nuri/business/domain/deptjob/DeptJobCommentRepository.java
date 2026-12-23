package nuri.business.domain.deptjob;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface DeptJobCommentRepository extends JpaRepository<DeptJobComment, Long> {

    Page<DeptJobComment> findByDeptTaskSnOrderByDeptTaskCmntSnDesc(Long deptTaskSn, Pageable pageable);

    /** 경로의 업무에 달린 댓글만 찾는다 — 다른 업무 번호로 남의 댓글을 가리키지 못한다. */
    Optional<DeptJobComment> findByDeptTaskCmntSnAndDeptTaskSn(Long deptTaskCmntSn, Long deptTaskSn);

    /**
     * 계정을 지울 때 그 사람이 쓴 댓글의 쓴 사람을 비운다. 댓글은 업무에 남는 기록이라 지우지 않는다.
     * 외래키가 NO ACTION 이라 사용자 행을 지우기 전에 불러야 한다. 벌크 UPDATE 는 감사 열을 채우지 않으므로 함께 쓴다.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            UPDATE DeptJobComment c SET c.userInsdIdntfr = null, c.lastMdfrId = :actorLoginId, c.mdfcnDt = :now
            WHERE c.userInsdIdntfr IN :esntlIds
            """)
    int releaseAuthorByEsntlIdIn(@Param("esntlIds") List<String> esntlIds,
            @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
