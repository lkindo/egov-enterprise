package nuri.business.domain.deptjob;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 부서 업무에 단 댓글. 고치지 않고 지우고 다시 쓴다. 업무를 지우면 외래키가 함께 지운다. */
@Entity
@Table(name = "tb_dept_task_cmnt")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DeptJobComment extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "dept_task_cmnt_sn")
    private Long deptTaskCmntSn;

    @Column(name = "dept_task_sn", nullable = false, updatable = false)
    private Long deptTaskSn;

    @Column(name = "cmnt_cn", nullable = false, updatable = false, length = 4000)
    private String cmntCn;

    /** 쓴 사람의 esntlId. 계정을 지우면 비운다({@link DeptJobCommentRepository#releaseAuthorByEsntlIdIn}). */
    @Column(name = "user_insd_idntfr", length = 20)
    private String userInsdIdntfr;

    public static DeptJobComment create(Long deptTaskSn, String cmntCn, String authorEsntlId) {
        DeptJobComment comment = new DeptJobComment();
        comment.deptTaskSn = Objects.requireNonNull(deptTaskSn);
        comment.cmntCn = Objects.requireNonNull(cmntCn);
        comment.userInsdIdntfr = Objects.requireNonNull(authorEsntlId);
        return comment;
    }
}
