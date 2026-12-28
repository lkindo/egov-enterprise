package nuri.business.core.bulk;

import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.media.Schema.RequiredMode;

/** 일괄 등록 파일의 한 칸을 받을 수 없는 이유. */
@Schema(description = "일괄 등록 파일에서 고쳐야 하는 칸")
public record BulkProblem(
        @Schema(description = "파일의 열 이름", requiredMode = RequiredMode.REQUIRED) String column,
        @Schema(description = "고쳐야 하는 이유", requiredMode = RequiredMode.REQUIRED) String message) {
}
