package nuri.business.service.meeting.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

@Schema(description = "회의에서 내가 맡은 할 일")
public record MeetingMyTodoDto(
        @Schema(description = "회의할일일련번호") Long mtgTodoSn,
        @Schema(description = "할일명") String todoNm,
        @Schema(description = "마감일자(yyyyMMdd)") String ddlnYmd,
        @Schema(description = "끝냈다고 적은 때") LocalDateTime cmptnDt,
        @Schema(description = "이 할 일로 만든 부서 업무") MeetingDto.MeetingTodoJob job,
        @Schema(description = "회의일련번호") Long mtgSn,
        @Schema(description = "회의명") String mtgNm,
        @Schema(description = "회의일자(yyyyMMdd)") String mtgYmd,
        @Schema(description = "확정차수. 끝냄을 적을 때 함께 보낸다") int cfmtnCycl) {
}
