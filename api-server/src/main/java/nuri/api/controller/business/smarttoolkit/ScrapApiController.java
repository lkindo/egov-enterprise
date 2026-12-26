package nuri.api.controller.business.smarttoolkit;
import nuri.api.support.PageRequests;

import jakarta.validation.Valid;
import nuri.business.service.scrap.ScrapService;
import nuri.business.service.scrap.dto.ScrapDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.security.util.SecurityUtil;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@Tag(name = "Scrap", description = "스크랩 관리 API")
@Slf4j
@RestController
@RequestMapping("/api/v1/scraps")
@RequiredArgsConstructor
public class ScrapApiController {

    private final ScrapService egovScrapService;

    @Operation(summary = "나의 스크랩 목록 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScrapApiController#getMyScrapList')")
    public ResponseEntity<ApiResponse<PageResponse<ScrapDto>>> getMyScrapList(
            @RequestParam(required = false) String searchWrd,
            @org.springframework.data.web.PageableDefault(size = 10) @nuri.api.support.UnsortedPageable Pageable pageable) {

        String userId = currentLoginId();
        Page<ScrapDto> pageResult = egovScrapService.getMyScrapList(userId, searchWrd, PageRequests.unsorted(pageable));

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "스크랩 상세 조회")
    @GetMapping("/{scrapSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScrapApiController#getScrap')")
    public ResponseEntity<ApiResponse<ScrapDto>> getScrap(@PathVariable Long scrapSn) {
        ScrapDto result = egovScrapService.getScrap(scrapSn);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "스크랩 등록")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScrapApiController#createScrap')")
    public ResponseEntity<ApiResponse<Long>> createScrap(@Valid @RequestBody ScrapDto dto) {
        String userId = currentLoginId();
        Long scrapSn = egovScrapService.createScrap(userId, dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(scrapSn));
    }

    @Operation(summary = "스크랩 수정", description = "목록 또는 상세 조회 시 받은 editToken이 없거나 현재 상태와 다르면 409입니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200", description = "OK", useReturnTypeSchema = true)
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "409", description = "편집 상태 불일치 또는 동일 주소 중복",
            useReturnTypeSchema = true)
    @PutMapping("/{scrapSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScrapApiController#updateScrap')")
    public ResponseEntity<ApiResponse<Void>> updateScrap(@PathVariable Long scrapSn, @Valid @RequestBody ScrapDto dto) {
        String userId = currentLoginId();
        egovScrapService.updateScrap(scrapSn, userId, dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "스크랩 삭제")
    @DeleteMapping("/{scrapSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScrapApiController#deleteScrap')")
    public ResponseEntity<ApiResponse<Void>> deleteScrap(@PathVariable Long scrapSn) {
        egovScrapService.deleteScrap(scrapSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 현재 인증 주체의 loginId. 미인증 폴백 "anonymous"(기존 동작 보존; 프로덕션은 Security 가 미인증을 선차단).
     * [정체성] 스크랩 소유/필터/감사는 frstRgtrId(=loginId) 기준이므로 loginId 를 쓴다(esntlId 아님).
     * 과거 esntlId 반환은 getScrapList 를 항상 빈 목록으로 만들던 버그였다.
     */
    private String currentLoginId() {
        return SecurityUtil.getCurrentLoginId().orElse("anonymous");
    }
}
