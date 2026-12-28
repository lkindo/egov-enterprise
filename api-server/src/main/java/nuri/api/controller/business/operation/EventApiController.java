package nuri.api.controller.business.operation;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.event.EventInfoService;
import nuri.business.service.event.dto.EventInfoDto;
import nuri.business.service.event.dto.EventInfoRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;

@Tag(name = "Event", description = "행사관리 API")
@RestController
@RequestMapping("/api/v1/admin/operation/events")
@RequiredArgsConstructor
public class EventApiController {

    private final EventInfoService eventInfoService;

    @Operation(summary = "행사 목록 조회", description = "기능별 행사 정보를 페이징하여 조회합니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.operation.EventApiController#getEventList')")
    public ResponseEntity<ApiResponse<PageResponse<EventInfoDto>>> getEventList(
            @Parameter(description = "행사 명칭·상세 내용 검색어(비우면 전체)")
            @RequestParam(required = false) String searchWrd,
            @Parameter(description = "온라인 신청 상태(RECRUITING 신청 접수 중 · CLOSED 신청 마감 · OFFLINE 신청 미운영, 비우면 전체)")
            @RequestParam(required = false) String status,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<EventInfoDto> result = eventInfoService.getEventList(searchWrd, status, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "행사 상세 조회", description = "행사 상세 정보를 조회합니다.")
    @GetMapping("/{evntSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.operation.EventApiController#getEvent')")
    public ResponseEntity<ApiResponse<EventInfoDto>> getEvent(
            @Parameter(description = "행사 일련번호", example = "1") @PathVariable Long evntSn) {
        return ResponseEntity.ok(ApiResponse.success(eventInfoService.getEvent(evntSn)));
    }

    @Operation(summary = "행사 정보 등록", description = "새로운 행사 정보를 등록합니다.")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.operation.EventApiController#createEvent')")
    public ResponseEntity<ApiResponse<Long>> createEvent(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody EventInfoRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(eventInfoService.createEvent(userDetails.getUsername(), request)));
    }

    @Operation(summary = "행사 정보 수정", description = "행사 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{evntSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.operation.EventApiController#updateEvent')")
    public ResponseEntity<ApiResponse<Void>> updateEvent(
            @AuthenticationPrincipal UserDetails userDetails,
            @PathVariable Long evntSn,
            @Valid @RequestBody EventInfoRequest request) {
        eventInfoService.updateEvent(evntSn, userDetails.getUsername(), request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "행사 정보 삭제", description = "외부인사나 진행 중인 참가 신청이 있으면 삭제할 수 없습니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("외부인사·참가 신청이 남음 (code: C014), 읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{evntSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.operation.EventApiController#deleteEvent')")
    public ResponseEntity<ApiResponse<Void>> deleteEvent(
            @PathVariable Long evntSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        eventInfoService.deleteEvent(evntSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
