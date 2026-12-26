package nuri.business.service.deptjob;

import java.util.regex.Pattern;
import nuri.business.domain.deptjob.DeptJobStatus;
import nuri.business.service.deptjob.dto.DeptJobSaveRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * 부서 업무 목록 조회 조건. 모순되거나 허용 범위를 벗어난 값은 조용히 넓히지 않고 400 으로 거부한다.
 */
public record DeptJobListFilter(
        String deptId,
        Long deptTaskBoxSn,
        boolean unassignedBox,
        String searchCondition,
        String keyword,
        boolean mineOnly,
        DeptJobListStatus status,
        DeptJobDueFilter dueFilter,
        String priority,
        String taskStatus) {

    private static final Pattern PRIORITY_PATTERN = Pattern.compile(DeptJobSaveRequest.PRIORITY_PATTERN);
    private static final Pattern STATUS_PATTERN = Pattern.compile(DeptJobStatus.PATTERN);

    public static DeptJobListFilter of(
            String deptId,
            Long deptTaskBoxSn,
            boolean unassignedBox,
            String searchCondition,
            String keyword,
            boolean mineOnly,
            DeptJobListStatus status,
            DeptJobDueFilter dueFilter,
            String priority,
            String taskStatus) {
        String normalizedDeptId = (deptId == null || deptId.isBlank()) ? null : deptId.trim();
        String normalizedSearchCondition = (searchCondition == null || searchCondition.isBlank())
                ? null
                : searchCondition.trim();
        if (normalizedSearchCondition != null
                && !"0".equals(normalizedSearchCondition)
                && !"1".equals(normalizedSearchCondition)
                && !"2".equals(normalizedSearchCondition)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "검색 기준은 0(업무명), 1(업무 내용), 2(담당자) 중 하나여야 합니다.");
        }
        if (deptTaskBoxSn != null && deptTaskBoxSn <= 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "업무함 번호는 양의 정수여야 합니다.");
        }
        if (unassignedBox && (deptTaskBoxSn != null || normalizedDeptId != null)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "업무함 미지정 조건은 특정 업무함이나 부서와 함께 지정할 수 없습니다.");
        }
        if (priority != null && !PRIORITY_PATTERN.matcher(priority).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "우선순위는 1(높음), 2(보통), 3(낮음) 중 하나여야 합니다.");
        }
        if (taskStatus != null && !STATUS_PATTERN.matcher(taskStatus).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "세부 상태는 TODO, DOING, DONE 중 하나여야 합니다.");
        }
        DeptJobListStatus resolvedStatus = status == null ? DeptJobListStatus.ALL : status;
        if (dueFilter != null && (resolvedStatus == DeptJobListStatus.DONE || DeptJobStatus.DONE.equals(taskStatus))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "완료 업무 조회에는 기한 필터를 함께 지정할 수 없습니다.");
        }
        if (resolvedStatus == DeptJobListStatus.OPEN && DeptJobStatus.DONE.equals(taskStatus)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "미완료 업무 조회에는 완료 세부 상태를 함께 지정할 수 없습니다.");
        }
        if (resolvedStatus == DeptJobListStatus.DONE && ("TODO".equals(taskStatus) || "DOING".equals(taskStatus))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "완료 업무 조회에는 미완료 세부 상태를 함께 지정할 수 없습니다.");
        }
        return new DeptJobListFilter(
                normalizedDeptId,
                deptTaskBoxSn,
                unassignedBox,
                normalizedSearchCondition,
                keyword,
                mineOnly,
                resolvedStatus,
                dueFilter,
                priority,
                taskStatus);
    }
}
