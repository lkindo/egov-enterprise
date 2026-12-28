package nuri.business.service.department.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.media.Schema.RequiredMode;
import java.util.List;
import nuri.business.core.bulk.BulkProblem;

/** 부서 일괄 등록 파일의 한 행을 검사한 결과. */
@Schema(description = "부서 일괄 등록 파일의 행 검사 결과")
public record DeptBulkCheckRow(
        @Schema(description = "엑셀의 행 번호", requiredMode = RequiredMode.REQUIRED) int rowNo,
        @Schema(description = "부서 경로. 이름 사이를 ' > ' 로 잇는다", requiredMode = RequiredMode.REQUIRED) String path,
        @Schema(description = "부서 설명", requiredMode = RequiredMode.REQUIRED) String ognzExpln,
        @Schema(description = "이미 있는 부서인가. 등록에서 건너뛴다", requiredMode = RequiredMode.REQUIRED) boolean existing,
        @Schema(description = "고쳐야 하는 칸. 비어 있으면 등록할 수 있다", requiredMode = RequiredMode.REQUIRED) List<BulkProblem> problems) {
}
