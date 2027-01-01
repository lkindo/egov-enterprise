package nuri.api.controller.foundation.controller.system.template;

import nuri.foundation.core.response.ApiResponse;
import nuri.business.service.template.dto.TemplateDto;
import nuri.business.service.template.TmplatInfoService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import io.swagger.v3.oas.annotations.Parameter;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.List;

/**
 * 커뮤니티 템플릿 정보 관리 API 컨트롤러
 */
@Tag(name = "Template", description = "템플릿 관리 API (Admin)")
@RestController("systemTemplateApiController")
@RequestMapping("/api/v1/admin/system/templates")
@RequiredArgsConstructor
public class TemplateApiController {

    private final TmplatInfoService tmplatInfoService;

    @Operation(summary = "템플릿 목록 조회", description = "시스템에 등록된 모든 게시판 템플릿 목록을 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.template.TemplateApiController#selectTmplatInfoList')")
    public ResponseEntity<ApiResponse<List<TemplateDto>>> selectTmplatInfoList() {
        List<TemplateDto> list = tmplatInfoService.selectTmplatInfoList();
        return ResponseEntity.ok(ApiResponse.success(list));
    }

    @Operation(summary = "템플릿 상세 조회", description = "특정 템플릿의 상세 정보를 조회합니다.")
    @GetMapping("/{tmpltId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.template.TemplateApiController#selectTmplatInfoDetail')")
    public ResponseEntity<ApiResponse<TemplateDto>> selectTmplatInfoDetail(@PathVariable("tmpltId") String tmpltId) {
        TemplateDto detail = tmplatInfoService.selectTmplatInfoDetail(tmpltId);
        return ResponseEntity.ok(ApiResponse.success(detail));
    }

    @Operation(summary = "템플릿 등록", description = "새로운 게시판 템플릿 정보를 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.template.TemplateApiController#insertTmplatInfo')")
    public ResponseEntity<ApiResponse<String>> insertTmplatInfo(@Valid @RequestBody TemplateDto tmplatInfo) {
        tmplatInfoService.insertTmplatInfo(tmplatInfo);
        // 템플릿 ID 는 요청이 정하고 서비스가 중복을 거부한다 — 그 값이 새 템플릿의 식별자다.
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(tmplatInfo.getTmpltId()));
    }

    /* 수정·삭제 신설 — 종전에는 등록·조회만 가능했다(감사 D11-02). */
    @Operation(summary = "템플릿 수정", description = "템플릿 정보를 수정합니다. 템플릿 ID 는 바꾸지 않습니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{tmpltId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.template.TemplateApiController#updateTmplatInfo')")
    public ResponseEntity<ApiResponse<TemplateDto>> updateTmplatInfo(
            @PathVariable("tmpltId") String tmpltId,
            @Valid @RequestBody TemplateDto tmplatInfo) {
        return ResponseEntity.ok(ApiResponse.success(tmplatInfoService.updateTmplatInfo(tmpltId, tmplatInfo)));
    }

    @Operation(summary = "템플릿 삭제", description = "템플릿을 삭제합니다. 게시판·커뮤니티 등 다른 기능이 참조 중인 템플릿은 삭제하지 않습니다(409).")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
                    description = "삭제 성공", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "409",
                    description = "읽은 버전과 다름 (code: C013) 또는 게시판·커뮤니티 등 다른 기능이 이 템플릿을 참조 중이라 삭제할 수 없음 (code: C014)",
                    content = @Content(mediaType = "application/json",
                            schema = @Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @DeleteMapping("/{tmpltId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.template.TemplateApiController#deleteTmplatInfo')")
    public ResponseEntity<ApiResponse<Void>> deleteTmplatInfo(
            @PathVariable("tmpltId") String tmpltId,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        tmplatInfoService.deleteTmplatInfo(tmpltId, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
