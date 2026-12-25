package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/** 통합 검색의 일정 한 건(ADR-0076). 반복 일정은 회차 하나만 싣는다. */
@Schema(description = "통합 검색의 일정")
public record ScheduleSearchItemDto(
        @Schema(description = "일정 번호. 반복 일정이면 다음 회차, 모두 지났으면 마지막 회차다", requiredMode = Schema.RequiredMode.REQUIRED)
        Long schdlSn,
        @Schema(description = "일정 이름", requiredMode = Schema.RequiredMode.REQUIRED) String schdlNm,
        @Schema(description = "공유 범위(1 부서·2 개인·3 전사)", nullable = true, types = {"string", "null"}) String schdlSeCd,
        @Schema(description = "시작일(yyyyMMdd)", nullable = true, types = {"string", "null"}) String schdlBgngYmd,
        @Schema(description = "종료일(yyyyMMdd). 비면 시작일과 같다", nullable = true, types = {"string", "null"}) String schdlEndYmd,
        @Schema(description = "반복 일정인가", requiredMode = Schema.RequiredMode.REQUIRED) boolean repeated) {
}
