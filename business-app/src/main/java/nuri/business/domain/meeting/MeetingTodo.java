package nuri.business.domain.meeting;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 회의에서 맡긴 일 하나. 부서 업무로 만들면 그 업무가 진행을 맡고, 만들지 않았으면 담당자가 여기에 끝냄을 적는다. */
@Entity
@Table(name = "tb_mtg_todo")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class MeetingTodo extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "mtg_todo_sn")
    private Long mtgTodoSn;

    @Column(name = "mtg_sn", nullable = false, updatable = false)
    private Long mtgSn;

    @Column(nullable = false)
    private int sortSeq;

    @Column(nullable = false, length = 100)
    private String todoNm;

    /** 맡은 사람의 내부 번호. 계정이 지워지면 비운다. */
    @Column(length = 20)
    private String picId;

    @Column(length = 8)
    private String ddlnYmd;

    private LocalDateTime cmptnDt;

    /** 이 할 일로 만든 부서 업무. 업무가 지워질 수 있어 외래 키로 잇지 않는다. */
    private Long deptTaskSn;

    public static MeetingTodo of(Long mtgSn, int order, String name, String assigneeId, String dueYmd) {
        MeetingTodo todo = new MeetingTodo();
        todo.mtgSn = Objects.requireNonNull(mtgSn, "mtgSn");
        todo.sortSeq = order;
        todo.todoNm = Objects.requireNonNull(name, "name");
        todo.picId = assigneeId;
        todo.ddlnYmd = dueYmd;
        return todo;
    }

    public boolean says(String name, String assigneeId, String dueYmd) {
        return todoNm.equals(name) && Objects.equals(picId, assigneeId) && Objects.equals(ddlnYmd, dueYmd);
    }

    public void moveTo(int order) {
        this.sortSeq = order;
    }

    /** 맡긴 일을 바꾼다. 앞에 적은 끝냄은 다른 일의 것이라 지운다. */
    public void rewrite(String name, String assigneeId, String dueYmd) {
        this.todoNm = Objects.requireNonNull(name, "name");
        this.picId = assigneeId;
        this.ddlnYmd = dueYmd;
        this.cmptnDt = null;
        this.deptTaskSn = null;
    }

    public void finish(LocalDateTime now) {
        this.cmptnDt = Objects.requireNonNull(now, "now");
    }

    public void resume() {
        this.cmptnDt = null;
    }

    public void linkTo(Long deptTaskSn) {
        this.deptTaskSn = Objects.requireNonNull(deptTaskSn, "deptTaskSn");
    }
}
