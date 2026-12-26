package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

@Schema(description = "요청 창구 상세")
public record RequestDeskDetailDto(
        @Schema(description = "요청창구일련번호") Long dmndCnterSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "요청창구명") String dmndCnterNm,
        @Schema(description = "안내글") String dmndCnterExpln,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"}) String useYn,
        @Schema(description = "담당자") List<Handler> handlers,
        @Schema(description = "담당자를 넣고 뺀 최근 기록 50건, 최근 순") List<Change> changes) {

    @Schema(name = "RequestDeskHandlerDto", description = "창구의 담당자")
    public record Handler(
            @Schema(description = "담당자의 내부 번호") String picId,
            @Schema(description = "담당자명") String picNm,
            @Schema(description = "지금 요청을 처리할 수 있는가. 계정을 쓰지 않거나 권한이 없으면 거짓이다") boolean ready) {
    }

    @Schema(name = "RequestDeskChangeDto", description = "담당자를 넣거나 뺀 기록")
    public record Change(
            @Schema(description = "변경유형코드", allowableValues = {"ADD", "REMOVE"}) String chgTypeCd,
            @Schema(description = "넣거나 뺀 담당자명. 계정이 지워졌으면 비어 있다") String picNm,
            @Schema(description = "바꾼 사람. 계정이 지워졌으면 비어 있다") String changedByNm,
            @Schema(description = "바꾼 때") LocalDateTime crtDt) {
    }
}
