package nuri.api.controller.foundation.controller.code.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import nuri.business.service.code.dto.CommonCodeDto;

/**
 * 업무 화면 선택 목록의 공통코드 한 항목 — 값(dtlCd)과 보이는 이름(dtlCdNm)만 싣는다.
 *
 * <p>상세 코드 설명(dtlCdExpln)은 싣지 않는다. 그룹마다 쓰임이 달라 결재 업무 구분(COM075)은 설명 칸에 기안 양식을 두고 결재
 * 조회 권한이 있어야 읽히는데, 로그인 사용자 누구나 읽는 이 조회가 그것을 내주면 그 권한을 우회한다. 이름이 비어 있는 기존 행(이름
 * 컬럼은 NULL 을 허용한다)은 코드 값을 이름으로 보인다 — 한 행 때문에 목록 전체가 계약 위반으로 거부되지 않게 한다.
 */
@Schema(description = "업무 화면 선택 목록의 공통코드 항목")
public record CommonCodeOptionResponse(
        @Schema(description = "상세 코드(선택 값)", requiredMode = Schema.RequiredMode.REQUIRED, maxLength = 12)
        String dtlCd,
        @Schema(description = "보이는 이름. 이름이 없는 행은 상세 코드 값이다", requiredMode = Schema.RequiredMode.REQUIRED, maxLength = 100)
        String dtlCdNm) {

    public static CommonCodeOptionResponse from(CommonCodeDto row) {
        String name = row.dtlCdNm() == null || row.dtlCdNm().isBlank() ? row.dtlCd() : row.dtlCdNm();
        return new CommonCodeOptionResponse(row.dtlCd(), name);
    }
}
