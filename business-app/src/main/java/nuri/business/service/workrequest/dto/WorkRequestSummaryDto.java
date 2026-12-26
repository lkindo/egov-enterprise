package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import nuri.business.domain.workrequest.WorkRequestRepository;

@Schema(description = "업무 요청 목록의 한 줄")
public record WorkRequestSummaryDto(
        @Schema(description = "업무요청일련번호") Long taskDmndSn,
        @Schema(description = "요청창구명") String dmndCnterNm,
        @Schema(description = "요청제목") String dmndTtl,
        @Schema(description = "요청상태코드", allowableValues = {"WAIT", "DOING", "DONE", "RJCT", "RTRCN"}) String dmndSttsCd,
        @Schema(description = "요청자명. 계정이 지워졌으면 비어 있다") String requesterNm,
        @Schema(description = "요청자의 부서명") String requesterDeptNm,
        @Schema(description = "담당자명. 맡은 사람이 없거나 계정이 지워졌으면 비어 있다") String handlerNm,
        @Schema(description = "내가 맡고 있는가") boolean handling,
        @Schema(description = "희망일자(yyyyMMdd)") String hopeYmd,
        @Schema(description = "요청한 때") LocalDateTime crtDt,
        @Schema(description = "완료일시") LocalDateTime cmptnDt) {

    public static WorkRequestSummaryDto of(WorkRequestRepository.Row row, String me) {
        return new WorkRequestSummaryDto(row.taskDmndSn(), row.dmndCnterNm(), row.dmndTtl(), row.dmndSttsCd(), row.requesterNm(),
                row.requesterDeptNm(), row.handlerNm(), me.equals(row.picId()), row.hopeYmd(), row.crtDt(), row.cmptnDt());
    }
}
