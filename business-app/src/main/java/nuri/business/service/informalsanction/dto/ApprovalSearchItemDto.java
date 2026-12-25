package nuri.business.service.informalsanction.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/** 통합 검색의 결재 문서 한 건(ADR-0076). */
@Schema(description = "통합 검색의 결재 문서")
public record ApprovalSearchItemDto(
        @Schema(description = "결재 문서 번호", requiredMode = Schema.RequiredMode.REQUIRED) Long ifmlAtrzSn,
        @Schema(description = "문서 제목", nullable = true, types = {"string", "null"}) String docTtl,
        @Schema(description = "기안자 이름", nullable = true, types = {"string", "null"}) String aplcntNm,
        @Schema(description = "요청일(yyyyMMdd)", nullable = true, types = {"string", "null"}) String reqYmd,
        @Schema(description = "문서의 지금 상태(A 대기·C 승인·R 반려·W 회수)", nullable = true, types = {"string", "null"}) String aprvYn) {
}
