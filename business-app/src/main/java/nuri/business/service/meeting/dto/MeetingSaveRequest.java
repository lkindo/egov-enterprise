package nuri.business.service.meeting.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import nuri.foundation.core.validation.Ymd;

/** 회의록 저장. 작성자는 받지 않는다 — 로그인한 사람으로 고정한다. */
@Schema(description = "회의록 저장 요청")
public record MeetingSaveRequest(
        @Schema(description = "화면이 읽은 버전. 고칠 때만 보낸다", nullable = true, types = {"integer", "null"}) @Min(0) Integer version,
        @Schema(description = "회의명") @NotBlank(message = "회의 제목을 입력해 주세요.")
        @Size(max = 200, message = "회의 제목은 200자까지 입력할 수 있습니다.") String mtgNm,
        @Schema(description = "회의일자(yyyyMMdd)") @NotBlank(message = "회의 날짜를 선택해 주세요.")
        @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "회의 날짜를 확인해 주세요.") String mtgYmd,
        @Schema(description = "회의시작시분(HHmm)") @NotBlank(message = "시작 시각을 입력해 주세요.")
        @Pattern(regexp = MeetingSaveRequest.TIME, message = "시작 시각을 확인해 주세요.") String mtgBgngHm,
        @Schema(description = "회의종료시분(HHmm)") @NotBlank(message = "종료 시각을 입력해 주세요.")
        @Pattern(regexp = MeetingSaveRequest.TIME, message = "종료 시각을 확인해 주세요.") String mtgEndHm,
        @Schema(description = "회의장소명", nullable = true, types = {"string", "null"})
        @Size(max = 100, message = "장소는 100자까지 입력할 수 있습니다.") String mtgPlcNm,
        @Schema(description = "첨부파일일련번호. 다른 업무가 쓰지 않는 묶음이어야 한다", nullable = true, types = {"integer", "null"}) Long atchFileSn,
        @Schema(description = "참석자의 내부 번호. 작성자는 넣지 않는다") @NotNull @Size(max = 50, message = "참석자는 50명까지 고를 수 있습니다.")
        List<@NotBlank @Size(max = 20) String> attendeeIds,
        @Schema(description = "안건. 보낸 순서대로 저장한다") @NotNull @Size(max = 20, message = "안건은 20개까지 적을 수 있습니다.")
        List<@NotNull @Valid MeetingAgendaInput> agendas,
        @Schema(description = "할 일. 보낸 순서대로 저장한다") @NotNull @Size(max = 30, message = "할 일은 30개까지 적을 수 있습니다.")
        List<@NotNull @Valid MeetingTodoInput> todos) {

    public static final String TIME = "^(?:|(?:[01][0-9]|2[0-3])[0-5][0-9])$";

    public record MeetingAgendaInput(
            @Schema(description = "안건명") @NotBlank(message = "안건 제목을 입력해 주세요.")
            @Size(max = 200, message = "안건 제목은 200자까지 입력할 수 있습니다.") String agndNm,
            @Schema(description = "논의와 결정", nullable = true, types = {"string", "null"})
            @Size(max = 4000, message = "안건 내용은 4,000자까지 입력할 수 있습니다.") String agndCn) {
    }

    public record MeetingTodoInput(
            @Schema(description = "이미 있는 할 일의 번호. 새로 적은 것이면 비운다", nullable = true, types = {"integer", "null"}) Long mtgTodoSn,
            @Schema(description = "할일명") @NotBlank(message = "할 일을 입력해 주세요.")
            @Size(max = 100, message = "할 일은 100자까지 입력할 수 있습니다.") String todoNm,
            @Schema(description = "담당자의 내부 번호. 작성자나 참석자여야 한다", nullable = true, types = {"string", "null"}) @Size(max = 20) String picId,
            @Schema(description = "마감일자(yyyyMMdd)", nullable = true, types = {"string", "null"})
            @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "기한을 확인해 주세요.") String ddlnYmd) {
    }
}
