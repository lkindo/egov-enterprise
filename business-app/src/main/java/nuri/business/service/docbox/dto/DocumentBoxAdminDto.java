package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "문서함 관리 목록 한 줄. 문서의 제목은 보이지 않는다")
public record DocumentBoxAdminDto(
        @Schema(description = "문서함일련번호") Long docBoxSn,
        @Schema(description = "문서함명") String docBoxNm,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"}) String useYn,
        @Schema(description = "한도크기(바이트)") Long limSz,
        @Schema(description = "휴지통을 포함해 쓰는 양(바이트)") Long usedSz,
        @Schema(description = "휴지통을 포함한 문서 수") long documents,
        @Schema(description = "볼 대상의 수") long targets) {
}
