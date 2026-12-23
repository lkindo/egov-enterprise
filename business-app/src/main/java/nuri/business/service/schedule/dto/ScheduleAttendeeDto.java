package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

/** 일정 참석자 한 사람. 일정을 볼 수 있는 사람 모두에게 보이므로 연락처와 로그인 ID 는 싣지 않는다. */
public record ScheduleAttendeeDto(
        @Schema(description = "사용자 고유 ID") String esntlId,
        @Schema(description = "이름") String userNm,
        @Schema(description = "소속 부서명") String deptNm,
        @Schema(description = "참석 응답(WAIT 미응답·ACCEPT 참석·DECLINE 불참)") String atndRspnsCd,
        @Schema(description = "답한 시각") LocalDateTime rspnsDt) {
}
