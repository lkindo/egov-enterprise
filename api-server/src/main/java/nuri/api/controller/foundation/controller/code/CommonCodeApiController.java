package nuri.api.controller.foundation.controller.code;

import nuri.business.service.code.CommonCodeChangeService;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CommonCodeChangeDto;
import nuri.business.service.code.dto.CmmnClCodeDto;
import nuri.business.service.code.dto.CmmnCodeDto;
import nuri.business.service.code.dto.CmmnCodeHierarchyDto;
import nuri.business.service.code.dto.CmmnDetailCodeDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;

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
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getChangeHistory')")
    public ResponseEntity<ApiResponse<PageResponse<CommonCodeChangeDto>>> getChangeHistory(
            @RequestParam(required = false) String cdId,
            @RequestParam(required = false) String clsfCd,
            @PageableDefault(size = 20) Pageable pageable) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(commonCodeChangeService.getChanges(cdId, clsfCd, pageable))));
    }

    // --- Classification Code (분류코드) ---

    @Operation(summary = "분류코드 목록 조회")
    @GetMapping("/cl")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getClCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnClCodeDto>>> getClCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) throws Exception {
        List<CmmnClCodeDto> list = commonCodeService.selectCmmnClCodeList(searchVO);
        int total = commonCodeService.selectCmmnClCodeListTotCnt(searchVO);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(list, searchVO.getPageIndex(), searchVO.getPageUnit(), total)));
    }

    @Operation(summary = "분류코드 상세 조회")
    @GetMapping("/cl/{clCode}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getClCode')")
    public ResponseEntity<ApiResponse<CmmnClCodeDto>> getClCode(@PathVariable String clCode) throws Exception {
        CmmnClCodeDto vo = new CmmnClCodeDto();
        vo.setClsfCd(clCode);
        return ResponseEntity.ok(ApiResponse.success(commonCodeService.selectCmmnClCodeDetail(vo)));
    }

    @Operation(summary = "분류코드 등록")
    @PostMapping("/cl")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createClCode')")
    public ResponseEntity<ApiResponse<String>> createClCode(@Valid @RequestBody CmmnClCodeDto vo) throws Exception {
        commonCodeService.insertCmmnClCode(vo);
        // 분류코드는 요청이 정하고 서비스가 중복을 거부한다 — 그 값이 새 분류의 식별자다.
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(vo.getClsfCd()));
    }

    @Operation(summary = "분류코드 수정")
    @PutMapping("/cl/{clCode}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateClCode')")
    public ResponseEntity<ApiResponse<Void>> updateClCode(@PathVariable String clCode, @Valid @RequestBody CmmnClCodeDto vo) throws Exception {
        vo.setClsfCd(clCode);
        commonCodeService.updateCmmnClCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "분류코드 삭제")
    @DeleteMapping("/cl/{clCode}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteClCode')")
    public ResponseEntity<ApiResponse<Void>> deleteClCode(@PathVariable String clCode) throws Exception {
        CmmnClCodeDto vo = new CmmnClCodeDto();
        vo.setClsfCd(clCode);
        commonCodeService.deleteCmmnClCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // --- Common Code (공통코드) ---

    @Operation(summary = "공통코드 목록 조회")
    @GetMapping("/cmmn")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getCmmnCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnCodeDto>>> getCmmnCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) throws Exception {
        List<CmmnCodeDto> list = commonCodeService.selectCmmnCodeList(searchVO);
        int total = commonCodeService.selectCmmnCodeListTotCnt(searchVO);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(list, searchVO.getPageIndex(), searchVO.getPageUnit(), total)));
    }

    @Operation(summary = "공통코드 상세 조회")
    @GetMapping("/cmmn/{codeId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getCmmnCode')")
    public ResponseEntity<ApiResponse<CmmnCodeDto>> getCmmnCode(@PathVariable String codeId) throws Exception {
        CmmnCodeDto vo = new CmmnCodeDto();
        vo.setCdId(codeId);
        return ResponseEntity.ok(ApiResponse.success(commonCodeService.selectCmmnCodeDetail(vo)));
    }

    @Operation(summary = "공통코드 등록")
    @PostMapping("/cmmn")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createCmmnCode')")
    public ResponseEntity<ApiResponse<String>> createCmmnCode(@Valid @RequestBody CmmnCodeDto vo) throws Exception {
        commonCodeService.insertCmmnCode(vo);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(vo.getCdId()));
    }

    @Operation(summary = "공통코드 계층 일괄 저장",
            description = "코드 탐색기 편집 결과(코드그룹의 소속 분류코드)를 일괄 반영합니다. 각 항목의 cdId·clsfCd·version 은 필수이며, "
                    + "불러온 뒤 다른 관리자가 고친 그룹이 하나라도 있으면 아무것도 바꾸지 않고 409 를 돌려줍니다.")
    @PutMapping("/cmmn/batch-hierarchy")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateCmmnCodeHierarchy')")
    public ResponseEntity<ApiResponse<Void>> updateCmmnCodeHierarchy(
            @io.swagger.v3.oas.annotations.parameters.RequestBody(required = true,
                    content = @io.swagger.v3.oas.annotations.media.Content(
                            array = @io.swagger.v3.oas.annotations.media.ArraySchema(
                                    schema = @io.swagger.v3.oas.annotations.media.Schema(implementation = CmmnCodeHierarchyDto.class),
                                    maxItems = CommonCodeService.MAX_HIERARCHY_BATCH_SIZE)))
            @RequestBody @jakarta.validation.constraints.Size(max = CommonCodeService.MAX_HIERARCHY_BATCH_SIZE)
            List<@jakarta.validation.constraints.NotNull @Valid CmmnCodeHierarchyDto> items) {
        commonCodeService.updateCmmnCodeHierarchy(items);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "공통코드 수정")
    @PutMapping("/cmmn/{codeId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateCmmnCode')")
    public ResponseEntity<ApiResponse<Void>> updateCmmnCode(@PathVariable String codeId, @Valid @RequestBody CmmnCodeDto vo) throws Exception {
        vo.setCdId(codeId);
        commonCodeService.updateCmmnCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "공통코드 삭제")
    @DeleteMapping("/cmmn/{codeId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteCmmnCode')")
    public ResponseEntity<ApiResponse<Void>> deleteCmmnCode(@PathVariable String codeId) throws Exception {
        CmmnCodeDto vo = new CmmnCodeDto();
        vo.setCdId(codeId);
        commonCodeService.deleteCmmnCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // --- Detail Code (상세코드) ---

    @Operation(summary = "상세코드 목록 조회")
    @GetMapping("/detail")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getDetailCodeList')")
    public ResponseEntity<ApiResponse<PageResponse<CmmnDetailCodeDto>>> getDetailCodeList(@Valid @ModelAttribute BaseSearchDto searchVO) throws Exception {
        List<CmmnDetailCodeDto> list = commonCodeService.selectCmmnDetailCodeList(searchVO);
        int total = commonCodeService.selectCmmnDetailCodeListTotCnt(searchVO);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(list, searchVO.getPageIndex(), searchVO.getPageUnit(), total)));
    }

    @Operation(summary = "상세코드 상세 조회")
    @GetMapping("/detail/{codeId}/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#getDetailCode')")
    public ResponseEntity<ApiResponse<CmmnDetailCodeDto>> getDetailCode(@PathVariable String codeId, @PathVariable String code) throws Exception {
        CmmnDetailCodeDto vo = new CmmnDetailCodeDto();
        vo.setCdId(codeId);
        vo.setDtlCd(code);
        return ResponseEntity.ok(ApiResponse.success(commonCodeService.selectCmmnDetailCodeDetail(vo)));
    }

    @Operation(summary = "상세코드 등록", description = "상세코드가 속할 코드그룹(cdId)이 먼저 등록돼 있어야 합니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "201",
                    description = "등록 성공 — 새 상세코드의 코드 ID 와 상세코드", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "404",
                    description = "상세코드가 속할 코드그룹(cdId)이 없음 (code: C007)",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @io.swagger.v3.oas.annotations.media.Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @PostMapping("/detail")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#createDetailCode')")
    public ResponseEntity<ApiResponse<DetailCodeKey>> createDetailCode(@Valid @RequestBody CmmnDetailCodeDto vo) throws Exception {
        commonCodeService.insertCmmnDetailCode(vo);
        // 상세코드는 (코드 ID, 상세코드) 두 값으로 식별한다(PUT·DELETE /detail/{codeId}/{code}).
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(new DetailCodeKey(vo.getCdId(), vo.getDtlCd())));
    }

    @Operation(summary = "상세코드 수정")
    @PutMapping("/detail/{codeId}/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#updateDetailCode')")
    public ResponseEntity<ApiResponse<Void>> updateDetailCode(@PathVariable String codeId, @PathVariable String code, @Valid @RequestBody CmmnDetailCodeDto vo) throws Exception {
        vo.setCdId(codeId);
        vo.setDtlCd(code);
        commonCodeService.updateCmmnDetailCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "상세코드 삭제")
    @DeleteMapping("/detail/{codeId}/{code}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeApiController#deleteDetailCode')")
    public ResponseEntity<ApiResponse<Void>> deleteDetailCode(@PathVariable String codeId, @PathVariable String code) throws Exception {
        CmmnDetailCodeDto vo = new CmmnDetailCodeDto();
        vo.setCdId(codeId);
        vo.setDtlCd(code);
        commonCodeService.deleteCmmnDetailCode(vo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** [ADR-0036] 상세코드 생성(201) 응답의 식별자 — 상세코드는 (코드 ID, 상세코드) 두 값으로 식별한다. */
    @io.swagger.v3.oas.annotations.media.Schema(description = "상세코드 식별자")
    public record DetailCodeKey(
            @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED,
                    description = "코드 ID") String cdId,
            @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED,
                    description = "상세코드") String dtlCd) {
    }
}
