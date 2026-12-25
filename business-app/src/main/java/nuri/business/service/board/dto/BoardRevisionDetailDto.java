package nuri.business.service.board.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/** 글을 고치기 전의 제목과 본문(ADR-0077). 본문은 조회 때도 정제한다. */
@Schema(description = "글을 고치기 전 제목과 본문")
public record BoardRevisionDetailDto(
        @Schema(description = "수정 이력 번호", requiredMode = Schema.RequiredMode.REQUIRED) Long pstRvsnSn,
        @Schema(description = "고치기 전 제목", nullable = true, types = {"string", "null"}) String pstTtl,
        @Schema(description = "고치기 전 본문(HTML)", nullable = true, types = {"string", "null"}) String pstCn) {
}
