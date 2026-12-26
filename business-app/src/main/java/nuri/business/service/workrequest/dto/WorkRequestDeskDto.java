package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "요청할 수 있거나 내가 접수함에서 보는 창구")
public record WorkRequestDeskDto(
        @Schema(description = "요청창구일련번호") Long dmndCnterSn,
        @Schema(description = "요청창구명") String dmndCnterNm,
        @Schema(description = "요청할 때 적을 내용을 알리는 안내글") String dmndCnterExpln,
        @Schema(description = "지금 요청을 받는가") boolean accepting,
        @Schema(description = "이 창구의 요청을 내 접수함에서 보는가") boolean inInbox) {
}
