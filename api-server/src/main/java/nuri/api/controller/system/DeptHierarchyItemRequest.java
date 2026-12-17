package nuri.api.controller.system;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import nuri.business.service.department.dto.DeptManageDto;

/**
 * 조직도 계층 일괄 저장 전용 요청 항목.
 *
 * <p>부서 등록/수정 DTO와 달리 계층 변경에 필요한 값만 받는다.</p>
 */
public record DeptHierarchyItemRequest(
        @NotBlank @Size(max = 20) String ognzId,
        @Size(max = 20) String upOgnzId,
        Integer sortOrdr,
        /** 조직도에서 받은 이 부서의 버전. 다른 관리자가 그 뒤에 이 부서를 바꿨으면 409 다. */
        @NotNull @Min(0) Integer version
) {
    DeptManageDto toDeptManageDto() {
        return DeptManageDto.builder()
                .ognzId(ognzId)
                .upOgnzId(upOgnzId)
                .sortOrdr(sortOrdr)
                .version(version)
                .build();
    }
}
