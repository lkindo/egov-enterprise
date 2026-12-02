package nuri.business.service.survey.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 설문 문항·선택 항목을 등록·수정·삭제한 결과. 하위 항목을 바꾸면 설문 머리의 버전이 오르므로, 같은 화면이 다음 요청(문항·선택
 * 항목·설문 수정)에 실을 새 버전을 함께 돌려준다.
 */
@Schema(description = "설문 문항·선택 항목을 바꾼 결과 — 대상 일련번호와 바뀐 뒤 설문 버전")
public record SurveyChildWriteResult(

        @Schema(description = "등록·수정·삭제한 문항 또는 선택 항목의 일련번호", requiredMode = Schema.RequiredMode.REQUIRED)
        Long id,

        @Schema(description = "바뀐 뒤 설문의 낙관적 잠금 버전. 다음 문항·선택 항목 요청(srvyVersion)과 설문 수정(version)에 싣는다",
                requiredMode = Schema.RequiredMode.REQUIRED)
        Integer srvyVersion) {
}
