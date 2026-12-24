package nuri.business.service.report.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "업무 보고를 받는 사람")
public record WorkReportReceiverDto(
        @Schema(description = "내부 번호") String esntlId,
        @Schema(description = "이름") String userNm) {
}
