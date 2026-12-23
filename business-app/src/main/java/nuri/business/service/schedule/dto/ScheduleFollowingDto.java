package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/** 같은 반복에서 지금 일정 뒤의 아직 끝나지 않은 회차. */
public record ScheduleFollowingDto(
        Long schdlSn,
        Integer version,
        @Schema(description = "시작일(yyyyMMdd)") String schdlBgngYmd,
        @Schema(description = "시작 시각(HHmm). 종일이면 비어 있다") String schdlBgngHm,
        @Schema(description = "날짜를 뺀 내용이 지금 일정과 똑같은가. 함께 고치기는 똑같은 회차에만 한다") boolean sameContents) {
}
