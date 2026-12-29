package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "볼 수 있는 문서함")
public record DocumentBoxDto(
        @Schema(description = "문서함일련번호") Long docBoxSn,
        @Schema(description = "문서함명") String docBoxNm,
        @Schema(description = "문서함설명") String docBoxExpln,
        @Schema(description = "사용여부. N 이면 읽기만 한다", allowableValues = {"Y", "N"}) String useYn,
        @Schema(description = "한도크기(바이트)") Long limSz,
        @Schema(description = "휴지통을 포함해 쓰는 양(바이트)") Long usedSz,
        @Schema(description = "휴지통을 뺀 문서 수") long documents,
        @Schema(description = "내가 쓰기 대상이고 사용 중인가") boolean writable) {
}
