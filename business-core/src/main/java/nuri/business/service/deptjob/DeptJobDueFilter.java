package nuri.business.service.deptjob;

import com.querydsl.core.types.dsl.BooleanExpression;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import nuri.business.domain.deptjob.DeptJobStatus;
import nuri.business.domain.deptjob.QDeptJob;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * 부서 업무 목록의 기한 필터. 판정 기준 날짜는 항상 한국 표준시({@code ServiceTime.clock()})의 {@code LocalDate}다.
 * 완료된 업무와 마감일이 비어 있는 업무는 기한 필터에서 제외한다.
 */
public enum DeptJobDueFilter {
    /** 기한 지남 + 오늘 마감 + 내일 마감. */
    URGENT("urgent"),
    OVERDUE("OVERDUE"),
    TODAY("TODAY"),
    TOMORROW("TOMORROW");

    private final String code;

    DeptJobDueFilter(String code) {
        this.code = code;
    }

    public String code() {
        return code;
    }

    /** 요청 값 해석. null 은 미적용이며, 빈 문자열과 모르는 값은 400 으로 거부한다. */
    public static DeptJobDueFilter from(String value) {
        if (value == null) {
            return null;
        }
        return switch (value) {
            case "urgent" -> URGENT;
            case "OVERDUE" -> OVERDUE;
            case "TODAY" -> TODAY;
            case "TOMORROW" -> TOMORROW;
            default -> throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "기한 구분은 urgent, OVERDUE, TODAY, TOMORROW 중 하나여야 합니다.");
        };
    }

    BooleanExpression condition(QDeptJob deptJob, LocalDate today) {
        String todayYmd = today.format(DateTimeFormatter.BASIC_ISO_DATE);
        String tomorrowYmd = today.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE);
        BooleanExpression activeWithDeadline = deptJob.deptTaskSttsCd.ne(DeptJobStatus.DONE)
                .and(deptJob.ddlnYmd.isNotNull())
                .and(deptJob.ddlnYmd.isNotEmpty());
        return switch (this) {
            case URGENT -> activeWithDeadline.and(deptJob.ddlnYmd.loe(tomorrowYmd));
            case OVERDUE -> activeWithDeadline.and(deptJob.ddlnYmd.lt(todayYmd));
            case TODAY -> activeWithDeadline.and(deptJob.ddlnYmd.eq(todayYmd));
            case TOMORROW -> activeWithDeadline.and(deptJob.ddlnYmd.eq(tomorrowYmd));
        };
    }
}
