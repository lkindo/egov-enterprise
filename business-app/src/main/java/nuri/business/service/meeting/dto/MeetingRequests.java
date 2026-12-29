package nuri.business.service.meeting.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/** 회의록의 확정·다시 열기와, 확정한 회의록에 남기는 표시의 요청. */
public final class MeetingRequests {

    private MeetingRequests() {
    }

    @Schema(description = "회의록 확정 요청")
    public record MeetingConfirmRequest(@Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version) {
    }

    @Schema(description = "회의록 다시 열기 요청")
    public record MeetingReopenRequest(
            @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
            @Schema(description = "다시 여는 사유") @NotBlank(message = "사유를 입력해 주세요.")
            @Size(max = 200, message = "사유는 200자까지 입력할 수 있습니다.") String chgRsn) {
    }

    /** 화면이 본 확정 차수를 함께 보낸다. 그사이 다시 열어 고친 회의록에 앞 차수의 표시를 남기지 않는다. */
    @Schema(description = "확정한 회의록에 표시를 남기는 요청")
    public record MeetingRoundRequest(@Schema(description = "화면이 본 확정 차수") @NotNull @Min(1) Integer cfmtnCycl) {
    }

    @Schema(description = "할 일을 끝냈거나 되돌리는 요청")
    public record MeetingTodoCompletionRequest(
            @Schema(description = "화면이 본 확정 차수") @NotNull @Min(1) Integer cfmtnCycl,
            @Schema(description = "끝냈으면 true, 되돌리면 false") @NotNull Boolean done) {
    }
}
