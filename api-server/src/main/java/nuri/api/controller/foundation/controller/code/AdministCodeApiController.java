package nuri.api.controller.foundation.controller.code;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.code.AdministCodeListFilter;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.code.AdministCodeService;
import nuri.business.service.code.dto.AdministCodeDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * 행정코드 관리 API 컨트롤러
 */
@Tag(name = "Administrative Code", description = "행정코드 관리 API")
@Slf4j
@RestController
@RequestMapping("/api/v1/admin/system/codes/administ")
@RequiredArgsConstructor
public class AdministCodeApiController {

    private final AdministCodeService administCodeService;

    @Operation(summary = "행정코드 목록 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.AdministCodeApiController#getAdministCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<AdministCodeDto>>> getAdministCodeList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @Parameter(description = "행정구역 구분 (1=법정동, 2=행정동)", schema = @Schema(allowableValues = {"1", "2"}))
            @RequestParam(required = false) String admdstSeCd,
            @Parameter(description = "사용 여부 (Y=활성, N=중단)", schema = @Schema(allowableValues = {"Y", "N"}))
            @RequestParam(required = false) String useYn) {

        var pageable = searchDto.toPageable();
        Page<AdministCodeDto> pageResult = administCodeService.getAdministCodeList(
                searchDto.getSearchKeyword(),
                AdministCodeListFilter.of(admdstSeCd, useYn),
                pageable);

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "행정코드 상세 조회")
    @GetMapping("/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.AdministCodeApiController#getAdministCodeDetail')")
    public ResponseEntity<ApiResponse<AdministCodeDto>> getAdministCodeDetail(@PathVariable String code) {
        AdministCodeDto dto = administCodeService.getAdministCodeDetail(code);
        return ResponseEntity.ok(ApiResponse.success(dto));
    }

    @Operation(summary = "행정코드 등록")
    @nuri.api.support.ConflictResponse("이미 등록된 행정 코드인 경우(CD01)")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.AdministCodeApiController#createAdministCode')")
    public ResponseEntity<ApiResponse<String>> createAdministCode(@Valid @RequestBody AdministCodeDto dto) {
        String code = administCodeService.createAdministCode(dto, currentLoginId());
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(code));
    }

    @Operation(summary = "행정코드 수정")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
                    description = "수정 성공", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "404",
                    description = "수정할 행정구역 코드가 없음(CD02), 또는 요청에 지정한 상위 행정구역 코드가 없음(C007) "
                            + "(code: CD02/C007)",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @io.swagger.v3.oas.annotations.media.Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.AdministCodeApiController#updateAdministCode')")
    public ResponseEntity<ApiResponse<Void>> updateAdministCode(@PathVariable String code, @Valid @RequestBody AdministCodeDto dto) {
        administCodeService.updateAdministCode(code, dto, currentLoginId());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "행정코드 삭제", description = "하위 행정구역 코드가 있으면 삭제할 수 없습니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("하위 행정구역 코드가 있음 (code: C014), 읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.AdministCodeApiController#deleteAdministCode')")
    public ResponseEntity<ApiResponse<Void>> deleteAdministCode(
            @PathVariable String code,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        administCodeService.deleteAdministCode(code, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 현재 인증 주체의 loginId(감사 컬럼 lastMdfrId=@LastModifiedBy 저장 축과 동일). 미인증 폴백 "anonymous"(프로덕션은 Security 가 미인증을 선차단). */
    private String currentLoginId() {
        return SecurityUtil.getCurrentLoginId().orElse("anonymous");
    }
}
