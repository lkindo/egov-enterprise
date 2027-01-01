package nuri.api.controller.foundation.controller.system.service.survey;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.survey.SurveyService;
import nuri.business.service.survey.dto.SurveyInfoDto;
import nuri.business.service.survey.dto.SurveyTemplateDto;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.business.service.survey.dto.SurveyChildWriteResult;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import io.swagger.v3.oas.annotations.Parameter;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.List;

/**
 * 설문 관리 + 일반 열람 API.
 *
 * <p>별칭 경로의 읽기는 제품 결정(설문 제출 일반 개방)에 따라 일반 사용자에게 열려 있다(V2_84, GAP-AUTH-001). 인가는 경로·핸들러별
 * operation binding 이다:
 * <ul>
 *   <li>{@code SURVEY_READ}: 별칭 경로({@code /api/v1/surveys/**})의 목록·상세·문항 조회와 템플릿 상세 —
 *       일반 사용자가 설문에 응답하기 위한 최소 읽기 집합(기본 그룹에 ROLE_USER 포함)</li>
 *   <li>{@code SURVEY_READ_ALL}: 정식 관리 경로({@code /api/v1/admin/system/surveys/**})의 조회와 별칭의 템플릿 목록</li>
 *   <li>{@code SURVEY_CREATE_ALL}·{@code SURVEY_UPDATE_ALL}·{@code SURVEY_DELETE_ALL}: 두 경로 모두에서
 *       템플릿과 설문·문항·항목의 생성/수정/삭제·복제 — 관리 기능</li>
 * </ul>
 * HTTP 계층({@code OperationAuthorizationManager})이 요청 경로의 binding 을, 메서드 계층
 * ({@code @PreAuthorize("@permissionPolicy.allowed(...)")})이 같은 핸들러의 binding 을 집행한다.
 * <b>여기서 메서드 인가를 지우면 안 된다</b> — {@code SecurityAuthAnnotationLinterTest} 가 모든 핸들러에
 * 자기 binding 을 가리키는 {@code @PreAuthorize} 를 요구한다.
 */
@Tag(name = "Survey", description = "설문 관리 API (관리는 SURVEY_*_ALL 권한, 열람은 SURVEY_READ 권한)")
@RestController("systemSurveyApiController")
@RequestMapping({"/api/v1/admin/system/surveys", "/api/v1/surveys"})
@RequiredArgsConstructor
public class SurveyApiController {

    private final SurveyService surveyService;

    // --- Templates ---

    @Operation(summary = "설문 템플릿 목록 페이징 조회")
    @GetMapping("/templates")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#getTemplates')")
    public ResponseEntity<ApiResponse<PageResponse<SurveyTemplateDto>>> getTemplates(
            @RequestParam(required = false) String keyword,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<SurveyTemplateDto> page = surveyService.getTmplatList(keyword, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "설문 템플릿 상세 조회")
    @GetMapping("/templates/{srvyTmpltSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#getTemplate')")
    public ResponseEntity<ApiResponse<SurveyTemplateDto>> getTemplate(@PathVariable Long srvyTmpltSn) {
        return ResponseEntity.ok(ApiResponse.success(surveyService.getTmplat(srvyTmpltSn)));
    }

    @Operation(summary = "설문 템플릿 등록")
    @PostMapping("/templates")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#insertTemplate')")
    public ResponseEntity<ApiResponse<Long>> insertTemplate(@Valid @RequestBody SurveyTemplateDto dto) {
        Long srvyTmpltSn = surveyService.insertTmplat(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(srvyTmpltSn));
    }

    // --- Survey Info ---

    @Operation(summary = "설문 정보 목록 페이징 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#getSurveys')")
    public ResponseEntity<ApiResponse<PageResponse<SurveyInfoDto>>> getSurveys(
            @RequestParam(required = false) String keyword,
            @io.swagger.v3.oas.annotations.Parameter(description = "진행 상태(ACTIVE 진행중 · SCHEDULED 예정 · CLOSED 종료 · DRAFT 작성 중, 비우면 전부)")
            @RequestParam(required = false) String status,
            @io.swagger.v3.oas.annotations.Parameter(description = "현재 사용자의 응답 여부(true 응답 완료 · false 미응답, 비우면 전부)")
            @RequestParam(required = false) Boolean responded,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<SurveyInfoDto> page = surveyService.getSurveyList(keyword, status, responded, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "설문 정보 상세 조회")
    @GetMapping("/{srvySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#getSurvey')")
    public ResponseEntity<ApiResponse<SurveyInfoDto>> getSurvey(@PathVariable Long srvySn) {
        return ResponseEntity.ok(ApiResponse.success(surveyService.getSurvey(srvySn)));
    }

    @Operation(summary = "설문 정보 등록")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#insertSurvey')")
    public ResponseEntity<ApiResponse<Long>> insertSurvey(@Valid @RequestBody SurveyInfoDto dto) {
        Long srvySn = surveyService.insertSurvey(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(srvySn));
    }

    @Operation(summary = "설문 복제", description = """
            설문을 문항·선택 항목까지 복제해 새 설문을 만들고 그 일련번호를 돌려줍니다. 응답은 복제하지 않습니다.
            사본의 제목과 기간은 요청으로 받습니다 — 원본 기간을 복사하면 같은 설문이 둘 열리고, 비우면 무기한 열립니다.""")
    @PostMapping("/{srvySn}/copy")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#copySurvey')")
    public ResponseEntity<ApiResponse<Long>> copySurvey(@PathVariable Long srvySn,
            @Valid @RequestBody nuri.business.service.survey.dto.SurveyCopyRequest request) {
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(surveyService.copySurvey(srvySn, request)));
    }

    @Operation(summary = "설문 정보 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{srvySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#updateSurvey')")
    public ResponseEntity<ApiResponse<Void>> updateSurvey(@PathVariable Long srvySn, @Valid @RequestBody SurveyInfoDto dto) {
        dto.setSrvySn(srvySn);
        surveyService.updateSurvey(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 정보 삭제", description = "문항·항목·응답도 함께 지웁니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{srvySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#deleteSurvey')")
    public ResponseEntity<ApiResponse<Void>> deleteSurvey(
            @PathVariable Long srvySn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        surveyService.deleteSurvey(srvySn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 템플릿 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/templates/{srvyTmpltSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#updateTemplate')")
    public ResponseEntity<ApiResponse<Void>> updateTemplate(@PathVariable Long srvyTmpltSn, @Valid @RequestBody SurveyTemplateDto dto) {
        dto.setSrvyTmpltSn(srvyTmpltSn);
        surveyService.updateTmplat(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 템플릿 삭제", description = "이 템플릿으로 만든 설문이 있으면 지울 수 없습니다(409 C014). 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013) 또는 이 템플릿으로 만든 설문이 있음 (code: C014)")
    @DeleteMapping("/templates/{srvyTmpltSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#deleteTemplate')")
    public ResponseEntity<ApiResponse<Void>> deleteTemplate(
            @PathVariable Long srvyTmpltSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        surveyService.deleteTmplat(srvyTmpltSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // --- Questions & Items ---

    @Operation(summary = "설문 문항 목록 조회")
    @GetMapping("/{srvySn}/questions")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#getQuestions')")
    public ResponseEntity<ApiResponse<List<SurveyQuestionDto>>> getQuestions(@PathVariable Long srvySn) {
        return ResponseEntity.ok(ApiResponse.success(surveyService.getQuestionList(srvySn)));
    }

    @Operation(summary = "설문 문항 수정")
    @PutMapping("/{srvySn}/questions/{srvyQstnSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#updateQuestion')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> updateQuestion(@PathVariable Long srvySn, @PathVariable Long srvyQstnSn, @Valid @RequestBody SurveyQuestionDto dto) {
        dto.setSrvySn(srvySn);
        dto.setSrvyQstnSn(srvyQstnSn);
        return ResponseEntity.ok(ApiResponse.success(surveyService.updateQuestion(dto)));
    }

    @Operation(summary = "설문 문항 삭제")
    @DeleteMapping("/{srvySn}/questions/{srvyQstnSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#deleteQuestion')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> deleteQuestion(
            @PathVariable Long srvySn,
            @PathVariable Long srvyQstnSn,
            @RequestParam @jakarta.validation.constraints.NotNull @jakarta.validation.constraints.Min(0) Integer srvyVersion) {
        return ResponseEntity.ok(ApiResponse.success(surveyService.deleteQuestion(srvySn, srvyQstnSn, srvyVersion)));
    }

    @Operation(summary = "설문 문항 등록")
    @PostMapping("/{srvySn}/questions")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#insertQuestion')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> insertQuestion(@PathVariable Long srvySn,
            @Valid @RequestBody SurveyQuestionDto dto) {
        dto.setSrvySn(srvySn);
        SurveyChildWriteResult created = surveyService.insertQuestion(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(created));
    }

    @Operation(summary = "설문 항목 수정")
    @PutMapping("/questions/items/{srvyArtclSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#updateItem')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> updateItem(@PathVariable Long srvyArtclSn, @Valid @RequestBody SurveyArticleDto dto) {
        dto.setSrvyArtclSn(srvyArtclSn);
        return ResponseEntity.ok(ApiResponse.success(surveyService.updateItem(dto)));
    }

    @Operation(summary = "설문 항목 삭제")
    @DeleteMapping("/questions/items/{srvyArtclSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#deleteItem')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> deleteItem(@PathVariable Long srvyArtclSn,
            @RequestParam @jakarta.validation.constraints.NotNull @jakarta.validation.constraints.Min(0) Integer srvyVersion) {
        return ResponseEntity.ok(ApiResponse.success(surveyService.deleteItem(srvyArtclSn, srvyVersion)));
    }

    @Operation(summary = "설문 항목 등록")
    @PostMapping("/questions/{srvyQstnSn}/items")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveyApiController#insertItem')")
    public ResponseEntity<ApiResponse<SurveyChildWriteResult>> insertItem(@PathVariable Long srvyQstnSn, @Valid @RequestBody SurveyArticleDto dto) {
        dto.setSrvyQstnSn(srvyQstnSn);
        SurveyChildWriteResult created = surveyService.insertItem(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(created));
    }
}
