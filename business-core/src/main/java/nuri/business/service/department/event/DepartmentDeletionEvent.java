package nuri.business.service.department.event;

import java.util.Objects;

/** 부서를 지우기 직전에 같은 트랜잭션에서 알린다. 그 부서를 외래키로 가리키는 선택 기능이 자기 행을 먼저 정리한다. */
public record DepartmentDeletionEvent(String ognzId) {

    public DepartmentDeletionEvent {
        Objects.requireNonNull(ognzId, "ognzId");
    }
}
