package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

/**
 * 같은 반복에서 내가 참석자인 뒤 회차. 상세가 준 것을 그대로 돌려보내 함께 답한다. 일정의 버전은 답을 바꿔도 그대로이므로 화면이 본 내
 * 답도 함께 대조한다.
 */
public record ScheduleInvitationDto(
        @NotNull
        @Schema(description = "일정 번호", requiredMode = Schema.RequiredMode.REQUIRED)
        Long schdlSn,
        @NotNull
        @Min(0)
        @Schema(description = "읽은 버전", requiredMode = Schema.RequiredMode.REQUIRED)
        Integer version,
        @Schema(description = "시작일(yyyyMMdd). 요청에서는 보지 않는다") String schdlBgngYmd,
        @NotBlank
        @Schema(description = "읽은 내 답", allowableValues = {"WAIT", "ACCEPT", "DECLINE"}, requiredMode = Schema.RequiredMode.REQUIRED)
        String atndRspnsCd) {
}
