package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

@Schema(description = "문서함 관리 상세")
public record DocumentBoxAdminDetailDto(
        @Schema(description = "문서함일련번호") Long docBoxSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "문서함명") String docBoxNm,
        @Schema(description = "문서함설명") String docBoxExpln,
        @Schema(description = "한도크기(바이트)") Long limSz,
        @Schema(description = "휴지통을 포함해 쓰는 양(바이트)") Long usedSz,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"}) String useYn,
        @Schema(description = "볼 대상") List<DocumentBoxTargetDto> targets) {

    @Schema(description = "문서함을 볼 대상과 지금의 이름")
    public record DocumentBoxTargetDto(
            @Schema(description = "대상구분코드", allowableValues = {"ALL", "DEPT", "USER"}) String trgtSeCd,
            @Schema(description = "부서의 번호. 대상이 부서일 때만 싣는다") String ognzId,
            @Schema(description = "사람의 번호. 대상이 사람일 때만 싣는다") String esntlId,
            @Schema(description = "사람의 이름") String userNm,
            @Schema(description = "부서명. 대상이 사람이면 그 사람의 부서명") String ognzNm,
            @Schema(description = "쓰기까지 여는가") boolean writes) {
    }
}
