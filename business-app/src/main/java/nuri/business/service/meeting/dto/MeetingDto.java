package nuri.business.service.meeting.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

@Schema(description = "회의록")
public record MeetingDto(
        @Schema(description = "회의일련번호") Long mtgSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "회의명") String mtgNm,
        @Schema(description = "회의일자(yyyyMMdd)") String mtgYmd,
        @Schema(description = "회의시작시분(HHmm)") String mtgBgngHm,
        @Schema(description = "회의종료시분(HHmm)") String mtgEndHm,
        @Schema(description = "회의장소명") String mtgPlcNm,
        @Schema(description = "첨부파일일련번호. 작성자와 참석자에게만 싣는다") Long atchFileSn,
        @Schema(description = "첨부가 있는가") boolean attached,
        @Schema(description = "회의상태코드", allowableValues = {"DRAFT", "CFMTN"}) String mtgSttsCd,
        @Schema(description = "확정차수. 한 번도 확정하지 않았으면 0") int cfmtnCycl,
        @Schema(description = "확정일시. 작성 중이면 비어 있다") LocalDateTime cfmtnDt,
        @Schema(description = "작성자의 내부 번호. 계정이 지워졌으면 비어 있다") String authorId,
        @Schema(description = "작성자명. 계정이 지워졌으면 비어 있다") String authorNm,
        @Schema(description = "참석자") List<MeetingAttendeeDto> attendees,
        @Schema(description = "안건") List<MeetingAgendaDto> agendas,
        @Schema(description = "할 일") List<MeetingTodoDto> todos,
        @Schema(description = "확정하거나 다시 연 기록. 최근 것부터") List<MeetingChangeDto> changes,
        @Schema(description = "지금 내가 할 수 있는 일") List<Action> actions) {

    @Schema(name = "MeetingAction")
    public enum Action {
        /** 고치기 */
        EDIT,
        /** 지우기 */
        DELETE,
        /** 확정 */
        CONFIRM,
        /** 다시 열기 */
        REOPEN,
        /** 읽었다고 확인 */
        ACKNOWLEDGE,
        /** 할 일을 부서 업무로 만들기 */
        MAKE_JOB
    }

    public record MeetingAttendeeDto(
            @Schema(description = "참석자의 내부 번호") String esntlId,
            @Schema(description = "참석자명") String userNm,
            @Schema(description = "부서명") String ognzNm,
            @Schema(description = "읽었다고 확인한 때") LocalDateTime idntyDt) {
    }

    public record MeetingAgendaDto(
            @Schema(description = "안건명") String agndNm,
            @Schema(description = "논의와 결정") String agndCn) {
    }

    public record MeetingTodoDto(
            @Schema(description = "회의할일일련번호") Long mtgTodoSn,
            @Schema(description = "할일명") String todoNm,
            @Schema(description = "담당자의 내부 번호. 계정이 지워졌으면 비어 있다") String picId,
            @Schema(description = "담당자명") String picNm,
            @Schema(description = "마감일자(yyyyMMdd)") String ddlnYmd,
            @Schema(description = "담당자가 끝냈다고 적은 때") LocalDateTime cmptnDt,
            @Schema(description = "내가 맡았는가") boolean mine,
            @Schema(description = "이 할 일로 만든 부서 업무") MeetingTodoJob job) {
    }

    /** 볼 수 없는 업무면 만들었다는 사실만 싣는다. */
    public record MeetingTodoJob(
            @Schema(description = "업무가 지금 있는가. 지워졌으면 다시 만들 수 있다") boolean present,
            @Schema(description = "부서업무일련번호. 볼 수 있는 업무만 싣는다") Long deptTaskSn,
            @Schema(description = "부서업무상태코드. 볼 수 있는 업무만 싣는다") String deptTaskSttsCd) {
    }

    public record MeetingChangeDto(
            @Schema(description = "변경유형코드", allowableValues = {"CFMTN", "REOPEN"}) String chgTypeCd,
            @Schema(description = "확정차수") int cfmtnCycl,
            @Schema(description = "한 사람. 계정이 지워졌으면 비어 있다") String actorNm,
            @Schema(description = "변경사유") String chgRsn,
            @Schema(description = "한 때") LocalDateTime crtDt) {
    }
}
