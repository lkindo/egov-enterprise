package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

/** 함께 바꿀 회차 하나. 상세가 준 번호와 버전을 그대로 돌려보낸다. 하나라도 다르면 전부 거절된다. */
public record ScheduleOccurrenceDto(
        @NotNull
        @Schema(description = "일정 번호", requiredMode = Schema.RequiredMode.REQUIRED)
        Long schdlSn,
        @NotNull
        @Min(0)
        @Schema(description = "읽은 버전", requiredMode = Schema.RequiredMode.REQUIRED)
        Integer version) {
}
