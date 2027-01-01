package nuri.api.controller.business.admin.content.banner;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.promotion.banner.BannerService;
import nuri.business.service.promotion.banner.dto.BannerDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.List;

/**
 * 배너 관리 API 컨트롤러 (Admin)
 */
@Tag(name = "Banner", description = "배너 관리 API (Admin)")
@RestController("systemBannerApiController")
@RequestMapping("/api/v1/admin/system/banners")
@RequiredArgsConstructor
public class BannerApiController {

    private final BannerService bannerService;

    @Operation(summary = "배너 목록 조회", description = "시스템에 등록된 배너들을 검색 조건에 따라 페이징 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#getBanners')")
    public ResponseEntity<ApiResponse<PageResponse<BannerDto>>> getBanners(
            @RequestParam(required = false) String keyword,
            @Parameter(description = "게시 상태 (Y=게시 중, N=대기 중)", schema = @Schema(allowableValues = {"Y", "N"}))
            @RequestParam(required = false) String rfltYn,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<BannerDto> pageResult = bannerService.getBannerList(keyword, rfltYn, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "배너 상세 조회", description = "특정 배너의 상세 정보를 조회합니다.")
    @GetMapping("/{bnrSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#getBanner')")
    public ResponseEntity<ApiResponse<BannerDto>> getBanner(
            @Parameter(description = "배너 일련번호") @PathVariable Long bnrSn) {
        return ResponseEntity.ok(ApiResponse.success(bannerService.getBanner(bnrSn)));
    }

    @Operation(summary = "배너 등록", description = "새로운 배너 정보를 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#insertBanner')")
    public ResponseEntity<ApiResponse<Long>> insertBanner(@Valid @RequestBody BannerDto dto) {
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(bannerService.insertBanner(dto)));
    }

    @Operation(summary = "배너 정보 수정", description = "기존 배너 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{bnrSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#updateBanner')")
    public ResponseEntity<ApiResponse<Void>> updateBanner(
            @PathVariable Long bnrSn,
            @Valid @RequestBody BannerDto dto) {
        dto.setBnrSn(bnrSn);
        bannerService.updateBanner(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "배너 삭제", description = "등록된 배너 정보를 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{bnrSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#deleteBanner')")
    public ResponseEntity<ApiResponse<Void>> deleteBanner(
            @PathVariable Long bnrSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        bannerService.deleteBanner(bnrSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "메인화면 호출용 배너 조회", description = "메인 화면에 노출하도록 설정된 배너 목록을 조회합니다.")
    @GetMapping("/reflected")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.banner.BannerApiController#getReflectedBanners')")
    public ResponseEntity<ApiResponse<List<BannerDto>>> getReflectedBanners() {
        return ResponseEntity.ok(ApiResponse.success(bannerService.getReflectedBanners()));
    }
}
