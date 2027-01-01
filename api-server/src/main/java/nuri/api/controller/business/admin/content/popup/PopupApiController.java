package nuri.api.controller.business.admin.content.popup;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.promotion.popup.PopupService;
import nuri.business.service.promotion.popup.dto.PopupDto;
import nuri.business.service.promotion.popup.dto.PopupSaveRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;

@Tag(name = "Popup", description = "팝업 관리 API (Admin)")
@RestController("systemPopupApiController")
@RequestMapping("/api/v1/admin/system/popups")
@RequiredArgsConstructor
public class PopupApiController {

    private final PopupService popupService;

    @Operation(summary = "팝업 목록 조회", description = "관리자가 팝업 목록을 페이지네이션하여 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.popup.PopupApiController#getPopups')")
    public ResponseEntity<ApiResponse<PageResponse<PopupDto>>> getPopups(
            @RequestParam(required = false) String searchWrd,
            @Parameter(
                    description = "게시 상태 (LIVE=게시 중, SCHEDULED=게시 예정, ENDED=게시 종료, OFF=대기 중, NO_PERIOD=기간 미지정)",
                    schema = @Schema(allowableValues = {"LIVE", "SCHEDULED", "ENDED", "OFF", "NO_PERIOD"}))
            @RequestParam(required = false) String postingState,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<PopupDto> page = popupService.getPopupList(searchWrd, postingState, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "팝업 상세 조회", description = "특정 팝업의 상세 정보를 조회합니다.")
    @GetMapping("/{popupSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.popup.PopupApiController#getPopup')")
    public ResponseEntity<ApiResponse<PopupDto>> getPopup(
            @Parameter(description = "팝업 일련번호") @PathVariable Long popupSn) {
        return ResponseEntity.ok(ApiResponse.success(popupService.getPopup(popupSn)));
    }

    @Operation(summary = "팝업 등록", description = "새로운 팝업을 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.popup.PopupApiController#createPopup')")
    public ResponseEntity<ApiResponse<Long>> createPopup(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody PopupSaveRequest popupDto) {
        String actorLoginId = nuri.business.security.util.SecurityUtil.resolveAuditActor(userDetails);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED)
                .body(ApiResponse.created(popupService.createPopup(actorLoginId, popupDto.toDto())));
    }

    @Operation(summary = "팝업 정보 수정", description = "기존 팝업의 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{popupSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.popup.PopupApiController#updatePopup')")
    public ResponseEntity<ApiResponse<Void>> updatePopup(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "팝업 일련번호") @PathVariable Long popupSn,
            @Valid @RequestBody PopupSaveRequest popupDto) {
        String actorLoginId = nuri.business.security.util.SecurityUtil.resolveAuditActor(userDetails);
        popupService.updatePopup(popupSn, actorLoginId, popupDto.toDto());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "팝업 삭제", description = "등록된 팝업을 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{popupSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.popup.PopupApiController#deletePopup')")
    public ResponseEntity<ApiResponse<Void>> deletePopup(
            @Parameter(description = "팝업 일련번호") @PathVariable Long popupSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        popupService.deletePopup(popupSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
