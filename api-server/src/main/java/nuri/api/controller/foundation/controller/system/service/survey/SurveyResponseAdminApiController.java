package nuri.api.controller.foundation.controller.system.service.survey;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import nuri.business.service.survey.SurveyResultService;
import nuri.business.service.survey.dto.SurveyResultDto;
import nuri.foundation.core.annotation.PrivacyAccess;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * 설문 응답 관리 API (Admin) — 목록·단건·삭제.
 *
 * <p>경로를 {@code /survey-responses} 로 둔 이유: {@code SurveyApiController} 가
 * {@code /api/v1/admin/system/surveys} 에 {@code @GetMapping("/{srvySn}")} 를 갖고 있어,
 * {@code /surveys/responses} 로 두면 숫자 경로와 의미상 충돌하기 쉽다. Spring 은 리터럴을
 * 우선하므로 동작은 하지만, 읽는 사람에게 함정이라 경로 자체를 분리했다.
 *
 * <p><b>목록·조회는 {@code SURVEY_RSP_READ}, 삭제·제출 취소는 {@code SURVEY_RSP_DELETE}</b> 로 권한을 나눈다.
 * 응답 내용에는 신상 정보가 없어(신상은 {@code tb_srvy_rspdnt} 쪽이다) 열람은 시스템 운영
 * 등급으로 충분하다. 그러나 <b>삭제는 되돌릴 수 없는 데이터 파괴</b>이고 설문 결과의 신뢰성에
 * 직결되므로 별도 권한으로 둔다 — 열람과 파괴를 같은 권한에 묶지 않는다. 기본 그룹은 둘 다
 * ROLE_ADMIN·ROLE_SYSTEM 이지만 열람만 주고 삭제는 주지 않는 배정이 가능하다.
 *
 * <p>권한 등급과 별개로 목록·단건 열람은 개인정보 접근으로 기록한다. 응답에는 연락처 같은 신상은 없지만
 * 응답자 이름·제출자 ID 와 그 사람의 답이 함께 실린다(이름·부서만 보이는 주소록 사용자 선택도 같은 기준으로 기록한다).
 */
@Tag(name = "SurveyResponseAdmin", description = "설문 응답 관리 API (Admin)")
@RestController("surveyResponseAdminApiController")
@RequestMapping("/api/v1/admin/system/survey-responses")
@RequiredArgsConstructor
public class SurveyResponseAdminApiController {

    private final SurveyResultService surveyResultService;

    @Operation(summary = "설문 응답 목록", description = "설문 번호(선택)와 응답자명 부분일치(선택)로 좁힌다. 행과 총건수는 같은 조건이다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyResponseAdminApiController#getResponses')")
    @PrivacyAccess("설문 응답 목록(응답자 이름·제출자 ID·응답 내용)")
    public ResponseEntity<ApiResponse<PageResponse<SurveyResultDto>>> getResponses(
            @RequestParam(required = false) Long srvySn,
            @RequestParam(required = false) String keyword,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<SurveyResultDto> page = surveyResultService.getResponseList(srvySn, keyword, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "설문 응답 단건 조회")
    @GetMapping("/{srvyRspnsSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyResponseAdminApiController#getResponse')")
    @PrivacyAccess("설문 응답 상세(응답자 이름·제출자 ID·응답 내용)")
    public ResponseEntity<ApiResponse<SurveyResultDto>> getResponse(@PathVariable Long srvyRspnsSn) {
        return ResponseEntity.ok(ApiResponse.success(surveyResultService.getResponse(srvyRspnsSn)));
    }

    @Operation(summary = "이전 답변 단건 삭제 (지원 종료)", description = "단건 삭제는 거부한다. 전체 제출 취소 경로로 전환해야 한다.", deprecated = true)
    @DeleteMapping("/{srvyRspnsSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyResponseAdminApiController#deleteResponse')")
    public ResponseEntity<ApiResponse<Void>> deleteResponse(@PathVariable Long srvyRspnsSn) {
        surveyResultService.deleteResponse(srvyRspnsSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 전체 제출 취소", description = "선택한 답변과 같은 설문·확인 가능한 제출자의 답변 전체를 취소한다. 취소한 답변은 복원되지 않는다.")
    @DeleteMapping("/{srvyRspnsSn}/submission")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyResponseAdminApiController#cancelSubmission')")
    public ResponseEntity<ApiResponse<Void>> cancelSubmission(@PathVariable Long srvyRspnsSn) {
        surveyResultService.cancelSubmission(srvyRspnsSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
