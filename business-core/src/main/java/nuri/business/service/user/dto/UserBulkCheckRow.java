package nuri.business.service.user.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.media.Schema.RequiredMode;
import java.util.List;
import nuri.business.core.bulk.BulkProblem;

/** 사용자 일괄 등록 파일의 한 행을 검사한 결과. 값은 올린 사람이 적은 그대로이며 전화번호만 하이픈과 공백을 뺐다. */
@Schema(description = "사용자 일괄 등록 파일의 행 검사 결과")
public record UserBulkCheckRow(
        @Schema(description = "엑셀의 행 번호", requiredMode = RequiredMode.REQUIRED) int rowNo,
        @Schema(description = "아이디", requiredMode = RequiredMode.REQUIRED) String userId,
        @Schema(description = "이름", requiredMode = RequiredMode.REQUIRED) String userNm,
        @Schema(description = "찾은 부서의 ID. 부서를 적지 않았거나 찾지 못했으면 빈 글", requiredMode = RequiredMode.REQUIRED) String ognzId,
        @Schema(description = "찾은 부서의 전체 경로. 찾지 못했으면 파일에 적힌 글", requiredMode = RequiredMode.REQUIRED) String deptPath,
        @Schema(description = "사번", requiredMode = RequiredMode.REQUIRED) String emplNo,
        @Schema(description = "직위", requiredMode = RequiredMode.REQUIRED) String ofcpsNm,
        @Schema(description = "이메일", requiredMode = RequiredMode.REQUIRED) String emlAddr,
        @Schema(description = "휴대전화", requiredMode = RequiredMode.REQUIRED) String mblTelno,
        @Schema(description = "사무실 전화", requiredMode = RequiredMode.REQUIRED) String officeTelno,
        @Schema(description = "고쳐야 하는 칸. 비어 있으면 등록할 수 있다", requiredMode = RequiredMode.REQUIRED) List<BulkProblem> problems) {
}
