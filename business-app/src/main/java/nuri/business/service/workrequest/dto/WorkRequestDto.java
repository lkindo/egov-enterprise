package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

@Schema(description = "업무 요청 상세")
public record WorkRequestDto(
        @Schema(description = "업무요청일련번호") Long taskDmndSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "지금 요청이 있는 창구") Long dmndCnterSn,
        @Schema(description = "요청창구명") String dmndCnterNm,
        @Schema(description = "요청제목") String dmndTtl,
        @Schema(description = "요청내용") String dmndCn,
        @Schema(description = "요청상태코드", allowableValues = {"WAIT", "DOING", "DONE", "RJCT", "RTRCN"}) String dmndSttsCd,
        @Schema(description = "희망일자(yyyyMMdd)") String hopeYmd,
        @Schema(description = "첨부파일일련번호. 요청자와 창구 담당자에게만 싣는다") Long atchFileSn,
        @Schema(description = "첨부가 있는가") boolean attached,
        @Schema(description = "요청자명. 계정이 지워졌으면 비어 있다") String requesterNm,
        @Schema(description = "요청자의 부서명") String requesterDeptNm,
        @Schema(description = "담당자명. 맡은 사람이 없거나 계정이 지워졌으면 비어 있다") String handlerNm,
        @Schema(description = "요청한 때") LocalDateTime crtDt,
        @Schema(description = "처음 맡은 때") LocalDateTime rcptDt,
        @Schema(description = "완료일시") LocalDateTime cmptnDt,
        @Schema(description = "내가 한 요청인가") boolean mine,
        @Schema(description = "지금 내가 할 수 있는 일") List<Action> actions,
        @Schema(description = "맡길 수 있는 담당자. 맡길 수 있을 때만 싣는다") List<Handler> candidates) {

    @Schema(name = "WorkRequestAction")
    public enum Action {
        /** 내용과 첨부 고치기 */
        EDIT,
        /** 취소 */
        CANCEL,
        /** 맡기, 담당자 바꾸기 */
        ASSIGN,
        /** 다른 창구로 넘기기 */
        TRANSFER,
        /** 반려 */
        REJECT,
        /** 완료 */
        COMPLETE,
        /** 완료한 요청 다시 열기 */
        REOPEN,
        /** 말 남기기 */
        TALK
    }

    @Schema(name = "WorkRequestHandler", description = "맡길 수 있는 담당자")
    public record Handler(
            @Schema(description = "담당자의 내부 번호") String picId,
            @Schema(description = "담당자명") String picNm,
            @Schema(description = "나인가") boolean me) {
    }
}
