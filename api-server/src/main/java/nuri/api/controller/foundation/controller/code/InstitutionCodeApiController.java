package nuri.api.controller.foundation.controller.code;

import jakarta.validation.Valid;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.code.InstitutionCodeService;
import nuri.business.service.code.dto.InstitutionCodeDto;
import nuri.business.service.code.dto.InstitutionCodeRecptnDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.data.domain.Page;
import org.springframework.web.bind.annotation.*;

/**
 * 기관코드 관리 API 컨트롤러
 */
@Tag(name = "Institution Code", description = "기관코드 관리 API")
@Slf4j
@RestController
@RequestMapping("/api/v1/admin/system/codes/institution")
@RequiredArgsConstructor
public class InstitutionCodeApiController {

    private final InstitutionCodeService institutionCodeService;

    @Operation(summary = "기관코드 목록 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.InstitutionCodeApiController#getInstitutionCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<InstitutionCodeDto>>> getInstitutionCodeList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @Parameter(description = "폐지 여부 (0=사용 중, 1=폐지)", schema = @Schema(allowableValues = {"0", "1"}))
            @RequestParam(required = false) String ablYn) {

        Page<InstitutionCodeDto> page = institutionCodeService.selectInstitutionCodeList(searchDto, ablYn);

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "기관코드 상세 조회")
    @GetMapping("/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.InstitutionCodeApiController#getInstitutionCodeDetail')")
    public ResponseEntity<ApiResponse<InstitutionCodeDto>> getInstitutionCodeDetail(@PathVariable String code) {
        InstitutionCodeDto dto = institutionCodeService.selectInstitutionCodeDetail(InstitutionCodeDto.builder().instCd(code).build());
        return ResponseEntity.ok(ApiResponse.success(dto));
    }

    @Operation(summary = "기관코드 수신 내역 조회")
    @GetMapping("/receptions")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.InstitutionCodeApiController#getInstitutionCodeRecptnList')")
    public ResponseEntity<ApiResponse<PageResponse<InstitutionCodeRecptnDto>>> getInstitutionCodeRecptnList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @Parameter(description = "처리 상태 (0=대기, 1=완료)", schema = @Schema(allowableValues = {"0", "1"}))
            @RequestParam(required = false) String procSe) {

        Page<InstitutionCodeRecptnDto> page = institutionCodeService.selectInstitutionCodeRecptnList(searchDto, procSe);

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "기관코드 수신 처리")
    @PostMapping("/receptions/process")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.InstitutionCodeApiController#processInstitutionCodeRecptn')")
    public ResponseEntity<ApiResponse<Void>> processInstitutionCodeRecptn(
            @Valid @RequestBody InstitutionCodeRecptnDto dto) {
        
        institutionCodeService.updateInstitutionCodeRecptn(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

}
