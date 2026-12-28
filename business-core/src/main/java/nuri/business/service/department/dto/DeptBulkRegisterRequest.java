package nuri.business.service.department.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import nuri.business.service.department.DeptBulkService;

/** 검사한 부서들을 한꺼번에 등록하는 요청. */
@Schema(description = "부서 일괄 등록 요청")
public record DeptBulkRegisterRequest(
        @NotEmpty(message = "등록할 부서가 없습니다")
        @Size(max = DeptBulkService.MAX_ROWS, message = "한 번에 등록할 부서가 너무 많습니다")
        @Schema(description = "파일에 적힌 순서의 부서") List<@NotNull @Valid Item> depts) {

    @Schema(name = "DeptBulkRegisterItem", description = "등록할 부서")
    public record Item(
            @NotBlank(message = "부서 경로는 필수입니다")
            @Size(max = DeptBulkService.MAX_PATH_LENGTH, message = "부서 경로가 너무 깁니다")
            @Schema(description = "부서 경로. 이름 사이를 '>' 로 잇는다") String path,

            @Size(max = 4000, message = "부서 설명은 최대 4000자입니다")
            @Schema(description = "부서 설명") String ognzExpln,

            @NotNull(message = "검사 결과의 부서 ID 가 필요합니다")
            @Size(max = 20, message = "부서 ID 는 최대 20자입니다")
            @Schema(description = "검사가 돌려준 이미 있는 부서의 ID. 새 부서면 빈 글") String ognzId,

            @NotNull(message = "검사 결과의 상위 부서 ID 가 필요합니다")
            @Size(max = 20, message = "상위 부서 ID 는 최대 20자입니다")
            @Schema(description = "검사가 돌려준 이미 있는 상위 부서의 ID. 없으면 빈 글") String upOgnzId) {
    }
}
