package nuri.business.service.deptjob;

import com.querydsl.core.types.dsl.BooleanExpression;
import nuri.business.domain.deptjob.DeptJobStatus;
import nuri.business.domain.deptjob.QDeptJob;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.data.domain.Sort;

/**
 * 업무 목록의 상태 구분과 그 순서. 순서가 같은 업무는 늘 번호가 큰 것(최근 등록)을 앞에 둔다 — 마지막 기준이 없으면 쪽을
 * 넘길 때 같은 업무가 두 번 나오거나 빠진다.
 */
public enum DeptJobListStatus {
    /** 전체. 최근 등록 순. */
    ALL(Sort.by(Sort.Order.desc("deptTaskSn"))),
    /** 할 일·진행 중. 마감이 빠른 순이고 마감일이 없는 업무는 뒤에 둔다. */
    OPEN(Sort.by(Sort.Order.asc("ddlnYmd").nullsLast(), Sort.Order.desc("deptTaskSn"))),
    /** 완료. 최근에 끝낸 순이고 완료일시를 모르는 업무는 뒤에 둔다. */
    DONE(Sort.by(Sort.Order.desc("cmptnDt").nullsLast(), Sort.Order.desc("deptTaskSn")));

    private final Sort sort;

    DeptJobListStatus(Sort sort) {
        this.sort = sort;
    }

    /** 요청 값. 보내지 않으면 전체다. 모르는 값을 전체로 받으면 오타가 조용히 다른 목록이 되므로 거부한다. */
    public static DeptJobListStatus from(String value) {
        if (value == null) {
            return ALL;
        }
        return switch (value) {
            case "all" -> ALL;
            case "open" -> OPEN;
            case "done" -> DONE;
            default -> throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "업무 상태 구분은 open(미완료), done(완료), all(전체) 중 하나여야 합니다.");
        };
    }

    Sort sort() {
        return sort;
    }

    /** 목록 조건. 전체면 null 이다. */
    BooleanExpression condition(QDeptJob deptJob) {
        return switch (this) {
            case ALL -> null;
            case OPEN -> deptJob.deptTaskSttsCd.ne(DeptJobStatus.DONE);
            case DONE -> deptJob.deptTaskSttsCd.eq(DeptJobStatus.DONE);
        };
    }
}
