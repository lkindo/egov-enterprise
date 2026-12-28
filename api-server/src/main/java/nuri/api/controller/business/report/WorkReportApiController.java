package nuri.api.controller.business.report;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.business.service.report.WorkReportService;
import nuri.business.service.report.dto.WorkReportDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@Tag(name = "WorkReport", description = "작업보고 관리 API")
@RestController
@RequestMapping("/api/v1/work-reports")
@RequiredArgsConstructor
public class WorkReportApiController {

    private final WorkReportService workReportService;

    @Operation(summary = "작업보고 목록 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.WorkReportApiController#getWorkReportList')")
    public ResponseEntity<ApiResponse<PageResponse<WorkReportDto>>> getWorkReportList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @Parameter(description = "조회 범위. all(기본, 전체 열람 권한자는 전체·일반 사용자는 본인)·mine(내 보고만). 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"all", "mine"}))
            @RequestParam(required = false) String scope) {
        Pageable pageable = searchDto.toPageable();
        boolean mineOnly = parseScope(scope);

        // ⚠ 종전에는 searchKeyword 를 첫 인자(searchId)에도 함께 넘겼다. searchId 는
        //   WorkReportRepositoryImpl 에서 userId.eq(...) 즉 **작성자 완전일치**로 쓰이므로,
        //   제목으로 검색하면 "작성자 == 검색어" 조건이 함께 걸려 항상 0건이 나왔다.
        //   제목 검색(rptTtl.contains)만 하도록 작성자 필터는 비워 둔다.
        //   (작성자로 좁히는 기능이 필요해지면 별도 파라미터로 받아야 한다.)
        Page<WorkReportDto> page = workReportService.getWorkReportList(
                null, null, searchDto.getSearchCondition(), searchDto.getSearchKeyword(), mineOnly, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    private static boolean parseScope(String scope) {
        if (scope == null || scope.isBlank()) {
            return false;
        }
        String normalized = scope.trim();
        if ("all".equals(normalized)) {
            return false;
        }
        if ("mine".equals(normalized)) {
            return true;
        }
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 범위는 all 또는 mine 중 하나여야 합니다.");
    }

    @Operation(summary = "작업보고 상세 조회")
    @GetMapping("/{rptpSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.WorkReportApiController#getWorkReport')")
    public ResponseEntity<ApiResponse<WorkReportDto>> getWorkReport(@PathVariable Long rptpSn) {
        WorkReportDto result = workReportService.getWorkReport(rptpSn);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "작업보고 등록")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.WorkReportApiController#createWorkReport')")
    public ResponseEntity<ApiResponse<Long>> createWorkReport(@Valid @RequestBody WorkReportDto dto) {
        // 작성자는 서비스가 인증 주체(loginId)로 fail-closed 고정한다 — 요청 값은 신뢰하지 않는다.
        Long rptpSn = workReportService.createWorkReport(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(rptpSn));
    }

    @Operation(summary = "작업보고 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{rptpSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.WorkReportApiController#updateWorkReport')")
    public ResponseEntity<ApiResponse<Void>> updateWorkReport(@PathVariable Long rptpSn, @Valid @RequestBody WorkReportDto dto) {
        dto.setRptpSn(rptpSn);
        workReportService.updateWorkReport(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "작업보고 삭제", description = "읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{rptpSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.WorkReportApiController#deleteWorkReport')")
    public ResponseEntity<ApiResponse<Void>> deleteWorkReport(
            @PathVariable Long rptpSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        workReportService.deleteWorkReport(rptpSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
