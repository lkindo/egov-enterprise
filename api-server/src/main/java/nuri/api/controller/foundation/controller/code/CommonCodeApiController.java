package nuri.api.controller.foundation.controller.code;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.ArraySchema;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.code.CommonCodeChangeService;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CmmnClCodeDto;
import nuri.business.service.code.dto.CmmnCodeDto;
import nuri.business.service.code.dto.CmmnCodeHierarchyDto;
import nuri.business.service.code.dto.CmmnDetailCodeDto;
import nuri.business.service.code.dto.CommonCodeChangeDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@Tag(name = "Common Code", description = "공통코드 관리 API")
@RestController
@RequestMapping("/api/v1/admin/system/codes")
@RequiredArgsConstructor
public class CommonCodeApiController {

    private final CommonCodeService commonCodeService;
    private final CommonCodeChangeService commonCodeChangeService;

    /**
     * 공통코드 변경 이력(2026-09-27 DIP B5 F11). 분류·그룹·상세의 등록·수정·삭제가 같은 트랜잭션에서 한 건씩 남는다.
     * 그룹 ID 를 주면 그 그룹과 상세 코드의 이력만, 분류 코드를 주면 그 분류 자신의 이력만 준다(둘을 함께 주면 400).
     * 코드 조회와 같은 권한(CODE_READ)이다.
     */
    @Operation(summary = "공통코드 변경 이력 조회", description = "최신순입니다. cdId 를 주면 그 그룹과 상세 코드의 이력만, clsfCd 를 주면 그 분류 자신의 이력만 돌려줍니다. 둘을 함께 주면 400 입니다.")
    @GetMapping("/change-history")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getChangeHistory')")
    public ResponseEntity<ApiResponse<PageResponse<CommonCodeChangeDto>>> getChangeHistory(
            @RequestParam(required = false) String cdId,
            @RequestParam(required = false) String clsfCd,
            @PageableDefault(size = 20) Pageable pageable) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(commonCodeChangeService.getChanges(cdId, clsfCd, pageable))));
    }

    // --- Classification Code (분류코드) ---

    @Operation(summary = "분류코드 목록 조회")
    @GetMapping("/cl")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getClCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnClCodeDto>>> getClCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(commonCodeService.selectCmmnClCodeList(searchVO))));
    }

    @Operation(summary = "분류코드 상세 조회")
    @GetMapping("/cl/{clCode}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getClCode')")
    public ResponseEntity<ApiResponse<CmmnClCodeDto>> getClCode(@PathVariable String clCode) {
        return ResponseEntity.ok(ApiResponse.success(
                commonCodeService.selectCmmnClCodeDetail(CmmnClCodeDto.builder().clsfCd(clCode).build())));
    }

    @Operation(summary = "분류코드 등록")
    @nuri.api.support.ConflictResponse("이미 등록된 분류 코드인 경우(CD01)")
    @PostMapping("/cl")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createClCode')")
    public ResponseEntity<ApiResponse<String>> createClCode(@Valid @RequestBody CmmnClCodeDto vo) {
        commonCodeService.insertCmmnClCode(vo);
        // 분류코드는 요청이 정하고 서비스가 중복을 거부한다 — 그 값이 새 분류의 식별자다.
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(vo.getClsfCd()));
    }

    @Operation(summary = "분류코드 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/cl/{clCode}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateClCode')")
    public ResponseEntity<ApiResponse<Void>> updateClCode(@PathVariable String clCode, @Valid @RequestBody CmmnClCodeDto vo) {
        vo.setClsfCd(clCode);
        commonCodeService.updateCmmnClCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "분류코드 삭제", description = "읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("다른 요청이 먼저 변경한 경우(C013)")
    @DeleteMapping("/cl/{clCode}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteClCode')")
    public ResponseEntity<ApiResponse<Void>> deleteClCode(
            @PathVariable String clCode,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        commonCodeService.deleteCmmnClCode(CmmnClCodeDto.builder().clsfCd(clCode).version(version).build());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // --- Common Code (공통코드) ---

    @Operation(summary = "공통코드 목록 조회")
    @GetMapping("/cmmn")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getCmmnCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnCodeDto>>> getCmmnCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(commonCodeService.selectCmmnCodeList(searchVO))));
    }

    @Operation(summary = "공통코드 상세 조회")
    @GetMapping("/cmmn/{codeId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getCmmnCode')")
    public ResponseEntity<ApiResponse<CmmnCodeDto>> getCmmnCode(@PathVariable String codeId) {
        return ResponseEntity.ok(ApiResponse.success(
                commonCodeService.selectCmmnCodeDetail(CmmnCodeDto.builder().cdId(codeId).build())));
    }

    @Operation(summary = "공통코드 등록")
    @nuri.api.support.ConflictResponse("이미 등록된 공통 코드 ID인 경우(CD01)")
    @PostMapping("/cmmn")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createCmmnCode')")
    public ResponseEntity<ApiResponse<String>> createCmmnCode(@Valid @RequestBody CmmnCodeDto vo) {
        commonCodeService.insertCmmnCode(vo);
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(vo.getCdId()));
    }

    @Operation(summary = "공통코드 계층 일괄 저장",
            description = "코드 탐색기 편집 결과(코드그룹의 소속 분류코드)를 일괄 반영합니다. 각 항목의 cdId·clsfCd·version 은 필수이며, "
                    + "불러온 뒤 다른 관리자가 고친 그룹이 하나라도 있으면 아무것도 바꾸지 않고 409 를 돌려줍니다.")
    @nuri.api.support.ConflictResponse("불러온 뒤 다른 관리자가 고친 그룹이 있음 — 아무것도 바꾸지 않음")
    @PutMapping("/cmmn/batch-hierarchy")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateCmmnCodeHierarchy')")
    public ResponseEntity<ApiResponse<Void>> updateCmmnCodeHierarchy(
            @io.swagger.v3.oas.annotations.parameters.RequestBody(required = true,
                    content = @Content(
                            array = @ArraySchema(
                                    schema = @Schema(implementation = CmmnCodeHierarchyDto.class),
                                    maxItems = CommonCodeService.MAX_HIERARCHY_BATCH_SIZE)))
            @RequestBody @Size(max = CommonCodeService.MAX_HIERARCHY_BATCH_SIZE)
            List<@NotNull @Valid CmmnCodeHierarchyDto> items) {
        commonCodeService.updateCmmnCodeHierarchy(items);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "공통코드 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/cmmn/{codeId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateCmmnCode')")
    public ResponseEntity<ApiResponse<Void>> updateCmmnCode(@PathVariable String codeId, @Valid @RequestBody CmmnCodeDto vo) {
        vo.setCdId(codeId);
        commonCodeService.updateCmmnCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "공통코드 삭제", description = "읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("다른 요청이 먼저 변경한 경우(C013)")
    @DeleteMapping("/cmmn/{codeId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteCmmnCode')")
    public ResponseEntity<ApiResponse<Void>> deleteCmmnCode(
            @PathVariable String codeId,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId(codeId).version(version).build());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // --- Detail Code (상세코드) ---

    @Operation(summary = "상세코드 목록 조회")
    @GetMapping("/detail")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getDetailCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnDetailCodeDto>>> getDetailCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(commonCodeService.selectCmmnDetailCodeList(searchVO))));
    }

    @Operation(summary = "상세코드 상세 조회")
    @GetMapping("/detail/{codeId}/{code}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getDetailCode')")
    public ResponseEntity<ApiResponse<CmmnDetailCodeDto>> getDetailCode(@PathVariable String codeId, @PathVariable String code) {
        return ResponseEntity.ok(ApiResponse.success(
                commonCodeService.selectCmmnDetailCodeDetail(CmmnDetailCodeDto.builder().cdId(codeId).dtlCd(code).build())));
    }

    @Operation(summary = "상세코드 등록", description = "상세코드가 속할 코드그룹(cdId)이 먼저 등록돼 있어야 합니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "201",
                    description = "등록 성공 — 새 상세코드의 코드 ID 와 상세코드", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "404",
                    description = "상세코드가 속할 코드그룹(cdId)이 없음 (code: C007)",
                    content = @Content(mediaType = "application/json",
                            schema = @Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @nuri.api.support.ConflictResponse("이미 등록된 상세 코드인 경우(CD01)")
    @PostMapping("/detail")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createDetailCode')")
    public ResponseEntity<ApiResponse<DetailCodeKey>> createDetailCode(@Valid @RequestBody CmmnDetailCodeDto vo) {
        commonCodeService.insertCmmnDetailCode(vo);
        // 상세코드는 (코드 ID, 상세코드) 두 값으로 식별한다(PUT·DELETE /detail/{codeId}/{code}).
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(new DetailCodeKey(vo.getCdId(), vo.getDtlCd())));
    }

    @Operation(summary = "상세코드 수정")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/detail/{codeId}/{code}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateDetailCode')")
    public ResponseEntity<ApiResponse<Void>> updateDetailCode(@PathVariable String codeId, @PathVariable String code, @Valid @RequestBody CmmnDetailCodeDto vo) {
        vo.setCdId(codeId);
        vo.setDtlCd(code);
        commonCodeService.updateCmmnDetailCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "상세코드 삭제", description = "읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("다른 요청이 먼저 변경한 경우(C013)")
    @DeleteMapping("/detail/{codeId}/{code}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteDetailCode')")
    public ResponseEntity<ApiResponse<Void>> deleteDetailCode(
            @PathVariable String codeId,
            @PathVariable String code,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        commonCodeService.deleteCmmnDetailCode(CmmnDetailCodeDto.builder().cdId(codeId).dtlCd(code).version(version).build());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** [ADR-0036] 상세코드 생성(201) 응답의 식별자 — 상세코드는 (코드 ID, 상세코드) 두 값으로 식별한다. */
    @Schema(description = "상세코드 식별자")
    public record DetailCodeKey(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "코드 ID") String cdId,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "상세코드") String dtlCd) {
    }
}
