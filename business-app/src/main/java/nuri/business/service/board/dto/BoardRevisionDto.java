package nuri.business.service.board.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.LocalDateTime;

/** 글의 수정 이력 한 줄(ADR-0077). 응답 전용이고 본문은 싣지 않는다. */
@Schema(description = "글을 고치기 전 내용 한 건(본문 제외)")
public record BoardRevisionDto(
        @Schema(description = "수정 이력 번호", requiredMode = Schema.RequiredMode.REQUIRED) Long pstRvsnSn,
        @Schema(description = "고치기 전 제목", nullable = true, types = {"string", "null"}) String pstTtl,
        @Schema(description = "고친 사람 이름. 계정이 없으면 null", nullable = true, types = {"string", "null"}) String editorName,
        @Schema(description = "고친 일시", requiredMode = Schema.RequiredMode.REQUIRED) LocalDateTime crtDt,
        @Schema(description = "지금 사용자가 지울 수 있는가(글의 작성자만)", requiredMode = Schema.RequiredMode.REQUIRED)
        boolean deletable) {
}
