package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

@Schema(description = "업무 요청의 대화와 처리 기록 한 줄")
public record WorkRequestRecordDto(
        @Schema(description = "업무요청처리이력일련번호") Long taskDmndPrcsHstrySn,
        @Schema(description = "처리구분코드",
                allowableValues = {"TALK", "RQST", "EDIT", "ASSIGN", "TRANSFER", "RELEASE", "RJCT", "DONE", "REOPEN", "RTRCN"}) String prcsSeCd,
        @Schema(description = "말이나 사유. 지운 말이면 비어 있다") String prcsCn,
        @Schema(description = "쓰거나 처리한 사람. 계정이 지워졌으면 비어 있다") String actorNm,
        @Schema(description = "맡게 된 담당자. 계정이 지워졌으면 비어 있다") String handlerNm,
        @Schema(description = "맡긴 사람과 맡게 된 담당자가 같은 사람인가. 이름이 같은 다른 사람과 구분한다") boolean selfAssigned,
        @Schema(description = "이 기록 뒤에 요청이 있던 창구") String dmndCnterNm,
        @Schema(description = "일어난 때") LocalDateTime crtDt,
        @Schema(description = "요청자가 쓰거나 한 일인가") boolean fromRequester,
        @Schema(description = "내가 쓰거나 한 일인가") boolean mine,
        @Schema(description = "지운 말인가") boolean erased,
        @Schema(description = "지금 내가 지울 수 있는 말인가") boolean erasable) {
}
