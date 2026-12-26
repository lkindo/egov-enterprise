package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "요청 창구 목록의 한 줄")
public record RequestDeskDto(
        @Schema(description = "요청창구일련번호") Long dmndCnterSn,
        @Schema(description = "요청창구명") String dmndCnterNm,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"}) String useYn,
        @Schema(description = "담당자 수") int handlerCount,
        @Schema(description = "지금 요청을 처리할 수 있는 담당자 수. 0이면 요청을 받지 못한다") int readyCount,
        @Schema(description = "끝나지 않은 요청 건수") long openCount) {
}
